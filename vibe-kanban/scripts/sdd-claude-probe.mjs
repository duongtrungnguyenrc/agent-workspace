import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { release, tmpdir } from "node:os";
import { join } from "node:path";
import { createClaudeSdkBackend } from "../server/gateway/runtimes/claude-sdk.ts";
import { agentTicket } from "../sdd/contracts/v0.ts";
import { draft, envelope, includesText } from "./sdd-harness-fixture.mjs";

const temporary = await mkdtemp(join(tmpdir(), "sdd-claude-probe-"));
const workspace = join(temporary, "workspace");
const runtimeHome = join(temporary, "runtime");
const key = "synthetic-sdd-claude-credential";
const calls = [];
let reply = draft(1);
let responseId = 0;
const server = createServer(async (request, response) => {
  try {
    if (request.method === "HEAD" && request.url === "/api/hello") {
      response.writeHead(200).end();
      return;
    }
    if (
      request.method !== "POST" ||
      !request.url?.startsWith("/v1/messages") ||
      request.headers["x-api-key"] !== key
    ) {
      response.writeHead(404).end();
      return;
    }
    const chunks = [];
    for await (const data of request) chunks.push(data);
    const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    calls.push(body);
    const answer = JSON.stringify(reply);
    const message = {
      id: `msg_probe_${++responseId}`,
      type: "message",
      role: "assistant",
      model: body.model,
      stop_reason: null,
      stop_sequence: null,
      content: [],
      usage: { input_tokens: 10, output_tokens: 0 },
    };
    if (!body.stream) {
      response.writeHead(200, { "Content-Type": "application/json" }).end(
        JSON.stringify({
          ...message,
          stop_reason: "end_turn",
          content: [{ type: "text", text: answer }],
          usage: { input_tokens: 10, output_tokens: 12 },
        }),
      );
      return;
    }
    response.writeHead(200, {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache",
    });
    function send(type, data = {}) {
      response.write(
        `event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`,
      );
    }
    send("message_start", { message });
    send("content_block_start", {
      index: 0,
      content_block: { type: "text", text: "" },
    });
    send("content_block_delta", {
      index: 0,
      delta: { type: "text_delta", text: answer },
    });
    send("content_block_stop", { index: 0 });
    send("message_delta", {
      delta: { stop_reason: "end_turn", stop_sequence: null },
      usage: { output_tokens: 12 },
    });
    send("message_stop");
    response.end();
  } catch {
    if (!response.headersSent) response.writeHead(400);
    response.end();
  }
});

try {
  await mkdir(workspace);
  await mkdir(runtimeHome);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const runtime = createClaudeSdkBackend();

  async function run(prompt, resumeId) {
    const source = calls.length;
    const complete = Promise.withResolvers();
    const events = [];
    const active = await runtime.launch({
      sessionId: "synthetic-claude-probe",
      prompt,
      resumeId,
      model: "claude-sonnet-4-6",
      workspace: {
        root: workspace,
        permissionMode: "read-only",
        networkMode: "restricted",
        approvalMode: "never",
      },
      environment: {
        PATH: process.env.PATH,
        CLAUDE_CONFIG_DIR: runtimeHome,
        ANTHROPIC_API_KEY: key,
        ANTHROPIC_BASE_URL: `http://127.0.0.1:${server.address().port}`,
      },
      emit(event) {
        events.push(event);
        if (event.type === "turn.completed") complete.resolve(event);
      },
    });
    let timer;
    try {
      const result = await Promise.race([
        complete.promise,
        active.done,
        new Promise((_, reject) => {
          timer = setTimeout(
            () => reject(new Error("Claude fixture turn timed out")),
            15_000,
          );
        }),
      ]);
      assert.equal(result.type, "turn.completed", result.error?.message);
      return {
        sessionId:
          events.find(({ type }) => type === "runtime.resume")?.payload
            .resumeId ?? resumeId,
        answer: events
          .filter(
            ({ type, payload }) =>
              type === "output.delta" && payload.channel === "answer",
          )
          .map(({ payload }) => payload.delta)
          .join(""),
        transcript: calls.slice(source).flatMap(({ messages }) => messages),
      };
    } finally {
      clearTimeout(timer);
      await active.cancel();
    }
  }

  const initial = await run(envelope);
  assert.ok(initial.sessionId, "missing installed Claude session");
  assert.ok(includesText(initial.transcript, envelope));
  assert.deepEqual(agentTicket.parse(JSON.parse(initial.answer)), draft(1));
  reply = draft(2);
  const feedback = await run("Synthetic human feedback", initial.sessionId);
  assert.equal(feedback.sessionId, initial.sessionId);
  assert.ok(includesText(feedback.transcript, envelope));
  assert.ok(includesText(feedback.transcript, "Synthetic human feedback"));
  assert.deepEqual(agentTicket.parse(JSON.parse(feedback.answer)), draft(2));

  const sdk = JSON.parse(
    await readFile(
      new URL(
        "../node_modules/@anthropic-ai/claude-agent-sdk/package.json",
        import.meta.url,
      ),
      "utf8",
    ),
  );
  const adapter = await readFile(
    new URL("../server/gateway/runtimes/claude-sdk.ts", import.meta.url),
  );
  console.log(
    JSON.stringify(
      {
        sdkVersion: sdk.version,
        system: `${process.platform} ${process.arch} ${release()}`,
        adapterHash: createHash("sha256").update(adapter).digest("hex"),
        provider: "local fixture with no real model credentials",
        contextEnvelopePreserved: true,
        structuredDraftValidated: true,
        resumePreservedContextAndFeedback: true,
      },
      null,
      2,
    ),
  );
} finally {
  server.closeAllConnections();
  if (server.listening) await new Promise((resolve) => server.close(resolve));
  await rm(temporary, { recursive: true, force: true });
}
