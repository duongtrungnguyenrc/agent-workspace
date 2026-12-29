import { Router } from "express";
import type { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import {
  currentWorkflowArtifact,
  currentWorkflowGate,
  getWorkflowRun,
} from "../sdd/persistence/workflow-run-repository.ts";

const uuid = z.string().uuid();
const gateDecision = z.strictObject({
  gate_id: z.int().positive(),
  target_ref: z.string().min(1).max(512),
  decision: z.enum(["approve", "reject"]),
});

type DecideGate = (db: DatabaseSync, input: z.infer<typeof gateDecision> & { run_id: string }) => unknown;

export function createWorkflowRunRouter(db: DatabaseSync, notify: () => void, decideDeliveryGate: DecideGate) {
  const router = Router();
  router.get("/tickets/:id/workflow-run", (req, res) => {
    const row = db
      .prepare("SELECT id FROM workflow_runs WHERE ticket_id = ? ORDER BY updated_at DESC, rowid DESC LIMIT 1")
      .get(Number(req.params.id));
    res.set("Cache-Control", "no-store").json(row ?? null);
  });
  router.get("/workflow-runs/:runId/trace", (req, res) => {
    const id = uuid.safeParse(req.params.runId);
    if (!id.success || !getWorkflowRun(db, id.data)) return res.status(404).json({ error: "Workflow run not found" });
    const after = req.get("Last-Event-ID") ?? req.query.after ?? "0";
    if (typeof after !== "string" || !/^\d+$/.test(after) || !Number.isSafeInteger(Number(after)))
      return res.status(400).json({ error: "Invalid trace cursor" });

    let cursor = Number(after);
    let lastCheckpoint = "";
    let lastWrite = Date.now();
    const page = db.prepare(`SELECT cursor, trace_id, phase_id, step_id, agent_id, parent_agent_id, hook_event,
      tool_name, ticket_id, gate_name, outcome, reason, token_usage_json, duration_ms, created_at
      FROM workflow_run_traces WHERE run_id = ? AND cursor > ? ORDER BY cursor LIMIT 100`);
    res.set({ "Content-Type": "text/event-stream", "Cache-Control": "no-store", "X-Accel-Buffering": "no" });
    res.flushHeaders();

    const pump = () => {
      if (res.destroyed || res.writableNeedDrain) return;
      const run = getWorkflowRun(db, id.data);
      if (!run) return res.end();
      const { phase, revision, ticket_id } = run;
      const gate = currentWorkflowGate(db, run);
      const review =
        gate?.name === "local_review"
          ? { checkout: currentWorkflowArtifact(db, run)?.payload.worktree?.checkout }
          : gate?.name === "pr_review"
            ? { pull_request_url: db.prepare("SELECT pr_url FROM tickets WHERE id = ?").get(ticket_id)?.pr_url }
            : {};
      const checkpoint = JSON.stringify({ phase, revision, gate, ticket_id, ...review });
      if (checkpoint !== lastCheckpoint) {
        res.write(`event: checkpoint\ndata: ${checkpoint}\n\n`);
        lastCheckpoint = checkpoint;
        lastWrite = Date.now();
      }
      for (const { token_usage_json, ...event } of page.all(id.data, cursor)) {
        const token_usage = token_usage_json ? JSON.parse(String(token_usage_json)) : null;
        const keepWriting = res.write(
          `id: ${event.cursor}\nevent: trace\ndata: ${JSON.stringify({ ...event, token_usage })}\n\n`,
        );
        cursor = Number(event.cursor);
        lastWrite = Date.now();
        if (!keepWriting) break;
      }
      if (Date.now() - lastWrite >= 15_000) {
        res.write(": keepalive\n\n");
        lastWrite = Date.now();
      }
    };
    const timer = setInterval(() => {
      try {
        pump();
      } catch {
        res.end();
      }
    }, 500);
    timer.unref();
    res.on("close", () => clearInterval(timer));
    pump();
  });
  router.post("/workflow-runs/:runId/gates", (req, res) => {
    const result = decideDeliveryGate(db, { run_id: uuid.parse(req.params.runId), ...gateDecision.parse(req.body) });
    notify();
    res.json(result);
  });
  return router;
}
