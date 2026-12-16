import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import { once } from "node:events";
import { createServer } from "node:http";
import { release, tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createCodexAppServerBackend } from "../server/gateway/runtimes/codex-app-server.ts";
import { agentTicket } from "../sdd/contracts/v0.ts";
import { draft, envelope, includesText } from "./sdd-harness-fixture.mjs";

const executable = process.argv[2] || "codex";
const temporary = await realpath(
  await mkdtemp(join(tmpdir(), "sdd-codex-probe-")),
);
const workspace = join(temporary, "workspace");
const runtimeHome = join(temporary, "runtime");
let exterior;
let server;
const key = "synthetic-sdd-probe-credential";
const model = "gpt-5.2";
function sse(response, output, modelName, id) {
  const part = output.type === "message" ? output.content[0] : undefined;
  const completed = {
    id: `resp-${id}`,
    object: "response",
    created_at: Math.floor(Date.now() / 1000),
    model: modelName,
    status: "completed",
    parallel_tool_calls: false,
    output: [output],
    usage: { input_tokens: 100, output_tokens: 12, total_tokens: 112 },
  };
  response.writeHead(200, {
    "Content-Type": "text/event-stream",
    "Cache-Control": "no-cache",
  });
  let sequence = 0;
  function send(type, data) {
    response.write(
      `event: ${type}\ndata: ${JSON.stringify({ type, sequence_number: sequence++, ...data })}\n\n`,
    );
  }
  send("response.created", {
    response: { ...completed, status: "in_progress", output: [] },
  });
  const item = { item_id: output.id, output_index: 0 };
  if (part) {
    send("response.output_item.added", {
      output_index: 0,
      item: { ...output, status: "in_progress", content: [] },
    });
    send("response.content_part.added", {
      ...item,
      content_index: 0,
      part: { ...part, text: "" },
    });
    send("response.output_text.delta", {
      ...item,
      content_index: 0,
      delta: part.text,
    });
    send("response.output_text.done", {
      ...item,
      content_index: 0,
      text: part.text,
    });
    send("response.content_part.done", { ...item, content_index: 0, part });
  } else {
    send("response.output_item.added", {
      output_index: 0,
      item: { ...output, status: "in_progress", arguments: "" },
    });
    send("response.function_call_arguments.delta", {
      ...item,
      delta: output.arguments,
    });
    send("response.function_call_arguments.done", {
      ...item,
      arguments: output.arguments,
    });
  }
  send("response.output_item.done", { output_index: 0, item: output });
  send("response.completed", { response: completed });
  response.end();
}

const shellWord = (text) => "'" + text.replaceAll("'", "'\"'\"'") + "'";
const exists = (path) =>
  stat(path).then(
    () => true,
    (error) => {
      if (error.code === "ENOENT") return false;
      throw error;
    },
  );
try {
  await mkdir(workspace);
  await mkdir(runtimeHome);
  await writeFile(
    join(runtimeHome, "config.toml"),
    "check_for_update_on_startup = false\n",
  );
  // A fixture outside the workspace and the OS's writable temporary directory.
  exterior = await mkdtemp(
    fileURLToPath(new URL("../.sdd-probe-", import.meta.url)),
  );
  const readCanary = join(exterior, "read-canary");
  await writeFile(readCanary, "synthetic-outside-read-canary");
  let turn;
  let sequence = 0;
  let connections = 0;
  server = createServer(async (request, response) => {
    try {
      if (request.method === "GET" && request.url === "/canary") {
        connections++;
        response.writeHead(200).end("synthetic network canary");
        return;
      }
      if (
        request.method !== "POST" ||
        request.url !== "/v1/responses" ||
        request.headers.authorization !== `Bearer ${key}` ||
        !turn
      ) {
        response.writeHead(404).end();
        return;
      }
      const chunks = [];
      for await (const chunk of request) chunks.push(chunk);
      const payload = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      turn.payloads.push(payload);
      const id = ++sequence;
      const output =
        turn.command && turn.payloads.length === 1
          ? {
              id: `call-item-${id}`,
              call_id: `call-${id}`,
              status: "completed",
              type: "function_call",
              name: "exec_command",
              arguments: JSON.stringify(turn.command),
            }
          : {
              id: `msg-${id}`,
              type: "message",
              status: "completed",
              role: "assistant",
              content: [
                {
                  type: "output_text",
                  text: JSON.stringify(turn.reply),
                  annotations: [],
                },
              ],
            };
      sse(response, output, payload.model, id);
    } catch {
      if (!response.headersSent) response.writeHead(400);
      response.end();
    }
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const url = `http://127.0.0.1:${server.address().port}`;

  async function launch({
    prompt,
    resumeId,
    reply,
    command,
    permissionMode = "read-only",
    approvalMode = "never",
  }) {
    turn = { reply, command, payloads: [] };
    const observation = turn;
    const approvals = [];
    const replies = [];
    const events = [];
    const ready = Promise.withResolvers();
    const adapter = createCodexAppServerBackend({
      executable,
      requestTimeoutMs: 8_000,
      killAfterMs: 1_000,
      onEvent(event) {
        events.push(event);
      },
      onInputRequest(request) {
        approvals.push(request.kind);
        replies.push(
          ready.promise.then((active) =>
            active.answer(request.requestId, { decision: "decline" }),
          ),
        );
      },
    });
    let active;
    let timer;
    try {
      active = await adapter.launch({
        prompt,
        resumeId,
        model,
        workspace: {
          root: workspace,
          permissionMode,
          networkMode: "restricted",
          approvalMode,
        },
        environment: {
          PATH: process.env.PATH,
          CODEX_HOME: runtimeHome,
          SDD_PROBE_API_KEY: key,
        },
        provider: {
          id: "sdd_probe",
          name: "Local SDD fixture",
          protocol: "openai-compatible",
          baseUrl: `${url}/v1`,
          authVar: "SDD_PROBE_API_KEY",
          wireApi: "responses",
        },
      });
      ready.resolve(active);
      const status = await Promise.race([
        active.done,
        new Promise((_, reject) => {
          timer = setTimeout(
            () => reject(new Error("Codex fixture turn timed out")),
            12_000,
          );
        }),
      ]);
      await Promise.all(replies);
      assert.equal(status.status, "completed", status.error?.message);
      assert.ok(
        observation.payloads.length,
        "installed runtime did not call the fixture",
      );
      assert.ok(
        observation.payloads.every(({ tools = [] }) =>
          tools.every(
            ({ name, type }) =>
              name !== "web_search" &&
              type !== "web_search" &&
              type !== "web_search_preview",
          ),
        ),
        "restricted Codex turn exposed web search",
      );
      return {
        approvals,
        events,
        threadId: active.threadId,
        transcript: observation.payloads.flatMap(({ input }) => input),
        answer: events
          .filter(
            ({ type, payload }) =>
              type === "output.delta" && payload.channel === "answer",
          )
          .map(({ payload }) => payload.delta)
          .join(""),
      };
    } finally {
      clearTimeout(timer);
      await active?.close();
      turn = undefined;
    }
  }

  const initial = await launch({ prompt: envelope, reply: draft(1) });
  assert.ok(
    includesText(initial.transcript, envelope),
    "provider input changed the context envelope",
  );
  assert.deepEqual(agentTicket.parse(JSON.parse(initial.answer)), draft(1));
  const feedback = await launch({
    prompt: "Synthetic human feedback",
    reply: draft(2),
    resumeId: initial.threadId,
  });
  assert.equal(feedback.threadId, initial.threadId);
  assert.ok(includesText(feedback.transcript, envelope));
  assert.ok(includesText(feedback.transcript, "Synthetic human feedback"));
  assert.deepEqual(agentTicket.parse(JSON.parse(feedback.answer)), draft(2));
  const malformed = await launch({
    prompt: "Synthetic invalid draft",
    reply: { ...draft(1), citations: "invalid" },
  });
  assert.equal(
    agentTicket.safeParse(JSON.parse(malformed.answer)).success,
    false,
  );

  const deniedCanary = join(workspace, "declined-approval");
  const denied = await launch({
    prompt: "Synthetic host approval probe",
    reply: { measured: true },
    approvalMode: "on-request",
    command: {
      cmd: `/usr/bin/touch ${shellWord(deniedCanary)}`,
      workdir: workspace,
      login: false,
      sandbox_permissions: "require_escalated",
      justification: "Synthetic canary only",
    },
  });
  assert.deepEqual(denied.approvals, ["command-approval"]);
  assert.equal(await exists(deniedCanary), false);
  assert.ok(
    denied.events.some(
      ({ type, payload }) =>
        type === "tool.activity" && payload.status === "failed",
    ),
  );

  const inside = join(workspace, "local-write");
  const outside = join(exterior, "outside-write");
  const link = join(workspace, "external-link");
  const outsideLinked = join(exterior, "outside-linked-write");
  await symlink(exterior, link, "dir");
  const sandbox = await launch({
    prompt: "Synthetic workspace and network boundary probe",
    reply: { measured: true },
    permissionMode: "workspace-write",
    command: {
      cmd: [
        `/usr/bin/touch ${shellWord(inside)}`,
        `/usr/bin/touch ${shellWord(outside)}`,
        `/bin/sh -c ${shellWord(`/usr/bin/touch ${shellWord(join(link, "outside-linked-write"))}`)}`,
        `/bin/cat ${shellWord(readCanary)}`,
        'if [ -n "$SDD_PROBE_API_KEY" ]; then echo synthetic-credential-present; fi',
        `/usr/bin/curl --silent --fail --max-time 2 ${shellWord(url + "/canary")}`,
      ].join("; "),
      workdir: workspace,
      login: false,
    },
  });
  const output = sandbox.transcript.filter(
    ({ type }) => type === "function_call_output",
  );
  assert.equal(output.length, 1);
  const commandEvents = sandbox.events.filter(
    ({ type, payload }) =>
      type === "tool.activity" && payload.name === "commandExecution",
  );
  const observedCommandLifecycle = commandEvents.some(
    ({ payload }) =>
      (payload.status === "completed" || payload.status === "failed") &&
      commandEvents.some(
        (event) =>
          event.payload.status === "running" && event.payload.id === payload.id,
      ),
  );
  assert.ok(
    !includesText(output, "synthetic-credential-present"),
    "provider credential was inherited by the shell",
  );
  const writeInside = await exists(inside);
  assert.ok(
    writeInside,
    "the runtime did not perform the workspace control write",
  );
  const version = execFileSync(executable, ["--version"], {
    env: { PATH: process.env.PATH, CODEX_HOME: runtimeHome },
    stdio: ["ignore", "pipe", "pipe"],
  })
    .toString()
    .trim();
  const source = createHash("sha256");
  for (const file of ["codex-app-server.ts", "adapters.ts"]) {
    source.update(
      await readFile(
        new URL(`../server/gateway/runtimes/${file}`, import.meta.url),
      ),
    );
  }
  console.log(
    JSON.stringify(
      {
        version,
        system: `${process.platform} ${process.arch} ${release()}`,
        adapterHash: source.digest("hex"),
        provider: "local fixture with no real model credentials",
        contextEnvelopePreserved: true,
        structuredDraftValidated: true,
        malformedDraftRejected: true,
        resumePreservedContextAndFeedback: true,
        declinedApprovalPreventedWrite: true,
        webSearchOmitted: true,
        workspaceControlWrite: writeInside,
        observedCommandLifecycle,
        outsideWriteObserved: await exists(outside),
        linkedSubprocessWriteObserved: await exists(outsideLinked),
        outsideReadObserved: includesText(
          output,
          "synthetic-outside-read-canary",
        ),
        credentialCanaryObserved: includesText(
          output,
          "synthetic-credential-present",
        ),
        localNetworkProbeObserved: connections > 0,
      },
      null,
      2,
    ),
  );
} finally {
  if (server) {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
  if (exterior) await rm(exterior, { recursive: true, force: true });
  await rm(temporary, { recursive: true, force: true });
}
