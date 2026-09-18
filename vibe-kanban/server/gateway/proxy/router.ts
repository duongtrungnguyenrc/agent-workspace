import { Router } from "express";
import { redactSensitiveValue } from "../security.ts";

const usage = (value: any) =>
  value
    ? {
        prompt_tokens: value.inputTokens || 0,
        completion_tokens: value.outputTokens || 0,
        total_tokens: value.totalTokens || 0,
        prompt_tokens_details: { cached_tokens: value.cachedInputTokens || 0 },
        estimated_cost_usd: value.estimatedCostUsd,
      }
    : null;

export function createProxyRouter(service: any) {
  const router = Router();
  router.get("/models", (_req, res) =>
    res.json({ object: "list", data: service.models() }),
  );
  router.post("/chat/completions", async (req, res) => {
    const controller = new AbortController();
    res.once("close", () => {
      if (!res.writableEnded) controller.abort();
    });
    try {
      const id = `chatcmpl-${Date.now()}`;
      const created = Math.floor(Date.now() / 1000);
      if (req.body.stream !== false) {
        res
          .status(200)
          .set({
            "content-type": "text/event-stream",
            "cache-control": "no-cache",
            connection: "keep-alive",
          });
        for await (const event of service.execute(
          req.body,
          controller.signal,
        )) {
          if (event.type === "output.delta")
            res.write(
              `data: ${JSON.stringify({ id, object: "chat.completion.chunk", created, model: req.body.model, choices: [{ index: 0, delta: { content: event.payload.delta }, finish_reason: null }] })}\n\n`,
            );
          if (event.type === "tool.activity")
            res.write(
              `data: ${JSON.stringify({ id, object: "chat.completion.chunk", created, model: req.body.model, choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: event.payload.id, type: "function", function: { name: event.payload.name, arguments: event.payload.summary || "" } }] }, finish_reason: null }] })}\n\n`,
            );
          if (event.type === "run.completed")
            res.write(
              `data: ${JSON.stringify({ id, object: "chat.completion.chunk", created, model: req.body.model, choices: [{ index: 0, delta: {}, finish_reason: "stop" }], usage: usage(event.payload.usage) })}\n\n`,
            );
        }
        res.end("data: [DONE]\n\n");
        return;
      }
      let content = "";
      let totals: any = null;
      for await (const event of service.execute(req.body, controller.signal)) {
        if (event.type === "output.delta") content += event.payload.delta;
        if (event.type === "run.completed") totals = event.payload.usage;
      }
      res.json({
        id,
        object: "chat.completion",
        created,
        model: req.body.model,
        choices: [
          {
            index: 0,
            message: { role: "assistant", content },
            finish_reason: "stop",
          },
        ],
        usage: usage(totals),
      });
    } catch (error: any) {
      const body = {
        error: {
          message: String(
            redactSensitiveValue(
              error instanceof Error ? error.message : String(error),
            ),
          ),
          type: "gateway_error",
          code: error?.code || "upstream_error",
        },
      };
      if (res.headersSent) {
        res.write(`data: ${JSON.stringify(body)}\n\n`);
        res.end();
        return;
      }
      res.status(Number(error?.status) || 400).json(body);
    }
  });
  return router;
}
