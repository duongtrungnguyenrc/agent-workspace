import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { openWorkspaceDatabase } from "../../sdd/persistence/workspace-database.ts";
import { loadWorkspaceConfig } from "../../workspace/engine-config.ts";
import {
  appendWorkflowArtifact,
  getWorkflowRun,
  openWorkflowRun,
  transitionWorkflowRun,
} from "../../sdd/persistence/workflow-run-repository.ts";
import { assemblePhaseContext, assertToolAllowed } from "../../sdd/runtime/workflow/tool-guardrails.mjs";
import { dispatchLifecycleHook, lifecycleHookNames } from "../../sdd/runtime/workflow/lifecycle-hooks.mjs";

const cli = fileURLToPath(new URL("../../cli/sdd.mjs", import.meta.url));

function prompt(workspace: string, text: string) {
  const payload = JSON.stringify({ hook_event_name: "UserPromptSubmit", prompt: text, session_id: "workflow-test" });
  const output = execFileSync(
    process.execPath,
    ["--no-warnings=ExperimentalWarning", cli, "agent-hooks", "dispatch", "--harness", "codex"],
    {
      cwd: workspace,
      env: { ...process.env, SDD_WORKSPACE: workspace, SDD_AGENT_WORKFLOW: "work" },
      input: payload,
      encoding: "utf8",
    },
  );
  return JSON.parse(output);
}

function nativeBefore(workspace: string, runId?: string, shell = false) {
  const payload = JSON.stringify({
    hook_event_name: "PreToolUse",
    session_id: "workflow-test",
    tool_name: shell ? "exec_command" : "edit_file",
    tool_input: shell ? { command: "node --version" } : { file_path: "source/example.ts", run_id: runId },
  });
  return JSON.parse(
    execFileSync(
      process.execPath,
      ["--no-warnings=ExperimentalWarning", cli, "agent-hooks", "dispatch", "--harness", "codex"],
      {
        cwd: workspace,
        env: { ...process.env, SDD_WORKSPACE: workspace, SDD_AGENT_WORKFLOW: "work" },
        input: payload,
        encoding: "utf8",
      },
    ) || "{}",
  );
}

test("managed prompt exposes durable run identity before ticket creation", () => {
  const workspace = mkdtempSync(join(tmpdir(), "sdd-workflow-run-"));
  try {
    const result = prompt(workspace, "Implement a new workspace runtime capability");
    const context = JSON.parse(result.hookSpecificOutput.additionalContext);
    assert.match(context.run_id, /^[0-9a-f-]{36}$/, "phase-run-id-missing");
    assert.equal(context.phase, "intake");
    assert.equal(context.ticket_id, undefined);
    assert.match(
      nativeBefore(workspace, undefined, true).hookSpecificOutput?.permissionDecisionReason ?? "",
      /shell.*not permitted/i,
      "unclassified-shell-guard-missing",
    );
    assert.match(nativeBefore(workspace, context.run_id).hookSpecificOutput.permissionDecisionReason, /not permitted/);
    assert.match(
      nativeBefore(workspace).hookSpecificOutput.permissionDecisionReason,
      /not permitted/,
      "Omitting run_id must not bypass the native session phase",
    );
  } finally {
    rmSync(workspace, { recursive: true, force: true });
  }
});

test("continuation decisions remain available during TDD handoff", () => {
  assert.ok(assemblePhaseContext("tdd", {}, {}).allowedTools.includes("continuation-decision"));
});

test("workflow run transitions are ordered, durable and idempotent", () => {
  const workspace = mkdtempSync(join(tmpdir(), "sdd-workflow-state-"));
  const dbPath = join(workspace, "workspace.sqlite");
  const db = openWorkspaceDatabase(dbPath, () => false);
  try {
    const config = loadWorkspaceConfig(workspace);
    const run = openWorkflowRun(db, config.config_revision);
    assert.equal(run.phase, "intake");
    const artifact = appendWorkflowArtifact(db, run.id, "intake", "intake_summary", { classification: "new" });
    const first = transitionWorkflowRun(db, run.id, "command-1", 1, artifact);
    assert.deepEqual(first, {
      run_id: run.id,
      command_id: "command-1",
      from_phase: "intake",
      to_phase: "sdd",
      revision: 2,
    });
    assert.deepEqual(transitionWorkflowRun(db, run.id, "command-1", 1, artifact), first);
    assert.throws(() => transitionWorkflowRun(db, run.id, "command-2", 1), /stale/);
    assert.equal(getWorkflowRun(db, run.id)?.phase, "sdd");
  } finally {
    db.close();
    rmSync(workspace, { recursive: true, force: true });
  }
});

test("phase context keeps static base stable and lifecycle hooks trace synchronously", () => {
  const traces: unknown[] = [];
  const context = assemblePhaseContext("intake", "base-instructions-v1", { run_id: "run" });
  const repeated = assemblePhaseContext("intake", "base-instructions-v1", { run_id: "run-2" });
  assert.equal(context.staticBase, repeated.staticBase);
  assert.ok(context.allowedTools.includes("ask_user"));
  assert.throws(() => assertToolAllowed("intake", "edit_file"), /not permitted/);
  assert.equal(lifecycleHookNames.length, 10);
  const result = dispatchLifecycleHook(
    { onTraceEvent: (trace: unknown) => traces.push(trace), beforeToolCall: () => "allowed" },
    "beforeToolCall",
    { phase: "intake", tool: "ask_user" },
  );
  assert.equal(result, "allowed");
  assert.equal(traces.length, 1);
});

test("MCP exposes the same durable run checkpoint as the native hook", async () => {
  const workspace = mkdtempSync(join(tmpdir(), "sdd-workflow-mcp-"));
  const client = new (await import("@modelcontextprotocol/sdk/client/index.js")).Client({
    name: "workflow-run-test",
    version: "1",
  });
  try {
    const native = prompt(workspace, "Inspect a new workflow request");
    const context = JSON.parse(native.hookSpecificOutput.additionalContext);
    await client.connect(
      new (await import("@modelcontextprotocol/sdk/client/stdio.js")).StdioClientTransport({
        command: process.execPath,
        args: [
          "--no-warnings=ExperimentalWarning",
          fileURLToPath(new URL("../../sdd/mcp.mjs", import.meta.url)),
          "--workspace",
        ],
        cwd: workspace,
        env: { ...process.env, SDD_WORKSPACE: workspace },
      }),
    );
    const tools = await client.listTools();
    assert.ok(tools.tools.some((tool) => tool.name === "workflow_run_get" && tool.annotations?.readOnlyHint));
    const result = await client.callTool({ name: "workflow_run_get", arguments: { run_id: context.run_id } });
    assert.equal(result.isError, undefined);
    const run = JSON.parse(result.content[0].text);
    assert.equal(run.id, context.run_id);
    assert.equal(run.phase, "intake");
    const advanced = await client.callTool({
      name: "workflow_run_transition",
      arguments: { run_id: context.run_id, command_id: "mcp-transition-1", expected_revision: 1 },
    });
    assert.equal(advanced.isError, true, "Missing intake evidence must block the transition");
    assert.match(advanced.content[0].text, /intake evidence/i);
    const continued = prompt(workspace, "Continue checking the current requirements");
    assert.equal(
      JSON.parse(continued.hookSpecificOutput.additionalContext).run_id,
      context.run_id,
      "The existing workflow checkpoint must survive a follow-up prompt",
    );
    const fresh = prompt(workspace, "New request: Document inventory reporting");
    assert.notEqual(JSON.parse(fresh.hookSpecificOutput.additionalContext).run_id, context.run_id);
    const resumed = prompt(workspace, `Resume ${context.run_id}`);
    const checkpoint = JSON.parse(resumed.hookSpecificOutput.additionalContext);
    assert.equal(checkpoint.run_id, context.run_id);
    assert.equal(checkpoint.phase, "intake");
    assert.equal(checkpoint.artifact.id, context.artifact.id);
  } finally {
    await client.close().catch(() => {});
    rmSync(workspace, { recursive: true, force: true });
  }
});

test("trace SSE resumes from the last observed cursor on reconnect", async (t) => {
  const workspace = mkdtempSync(join(tmpdir(), "sdd-trace-"));
  const db = openWorkspaceDatabase(join(workspace, "workspace.sqlite"), () => false);
  const express = (await import("express")).default;
  const { createApiRouter } = await import("../../server/api.ts");
  const { recordWorkflowTrace } = await import("../../sdd/persistence/workflow-run-repository.ts");
  const run = openWorkflowRun(db, loadWorkspaceConfig(workspace).config_revision);
  const other = openWorkflowRun(db, run.workspace_config_revision);
  recordWorkflowTrace(db, run.id, { hook_event: "first", phase_id: "intake" });
  recordWorkflowTrace(db, other.id, { hook_event: "private_other_run", phase_id: "intake" });
  recordWorkflowTrace(db, run.id, { hook_event: "next", phase_id: "intake" });
  const app = express();
  app.use("/api", createApiRouter({}, { db, notify() {}, notifyWorkspace() {} }));
  const server = app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  t.after(() => {
    server.closeAllConnections();
    server.close();
    db.close();
    rmSync(workspace, { recursive: true, force: true });
  });
  const controller = new AbortController();
  try {
    const response = await fetch(`http://127.0.0.1:${address.port}/api/workflow-runs/${run.id}/trace`, {
      headers: { "Last-Event-ID": "1" },
      signal: controller.signal,
    });
    assert.equal(response.status, 200, "trace-stream-cursor-missing");
    assert.match(response.headers.get("content-type") ?? "", /text\/event-stream/);
    const reader = response.body!.getReader();
    const decoder = new TextDecoder();
    let received = "";
    while (!received.includes("event: trace")) {
      const chunk = await reader.read();
      assert.equal(chunk.done, false);
      received += decoder.decode(chunk.value, { stream: true });
    }
    assert.match(received, /id: 3\nevent: trace\ndata: .*"hook_event":"next"/);
    assert.doesNotMatch(received, /private_other_run|"hook_event":"first"/);
  } finally {
    controller.abort();
  }
});
