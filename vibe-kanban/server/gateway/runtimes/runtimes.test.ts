import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
// @ts-expect-error production migrations intentionally live in JavaScript
import { openDb } from "../../../cli/domain.mjs";
import { createGatewayPersistence } from "../persistence/service.ts";
import { claudeRuntime, codexRuntime } from "./adapters.ts";
import { createRuntimeManager } from "./service.ts";

const waitFor = async (check: () => boolean, timeout = 3000) => {
  const started = Date.now();
  while (!check()) {
    if (Date.now() - started > timeout) throw new Error("timed out waiting for runtime");
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
};

function setup() {
  const directory = mkdtempSync(join(tmpdir(), "vk-runtime-"));
  const previous = process.env.VIBE_KANBAN_DB;
  process.env.VIBE_KANBAN_DB = join(directory, "test.sqlite");
  const db = openDb();
  const persistence = createGatewayPersistence(db);
  const conversation = persistence.createConversation({ title: "Runtime test" });
  const workspace = persistence.selectWorkspace({ root: directory, approvalMode: "never" });
  const createSession = () => {
    const run = persistence.startRun({ conversationId: conversation.id, kind: "agent", runtimeId: "codex" });
    return persistence.startSession({ runId: run.id, runtimeId: "codex", workspaceId: workspace.id });
  };
  const close = () => { db.close(); if (previous === undefined) delete process.env.VIBE_KANBAN_DB; else process.env.VIBE_KANBAN_DB = previous; rmSync(directory, { recursive: true, force: true }); };
  return { persistence, createSession, close };
}

const fixtureRuntime: any = {
  id: "codex", name: "Fixture", executable: process.execPath, detectArgs: ["--version"],
  buildArgs(input: any) {
    if (input.prompt === "wait") return ["-e", "setInterval(()=>{},1000)"];
    const script = [
      `console.log(JSON.stringify({type:'resume',resumeId:'fixture-resume'}))`,
      `console.log(JSON.stringify({type:'output',text:process.env.VK_RUNTIME_TEST_SECRET||'safe'}))`,
      `console.log(JSON.stringify({type:'tool',id:'tool-fixture'}))`,
      `console.log(JSON.stringify({type:'usage'}))`,
    ].join(";");
    return ["-e", script];
  },
  parseLine(line: string) {
    const event=JSON.parse(line);
    if(event.type==="resume")return [{type:"runtime.resume",payload:{resumeId:event.resumeId}}];
    if(event.type==="output")return [{type:"output.delta",payload:{channel:"answer",delta:event.text}}];
    if(event.type==="tool")return [{type:"tool.activity",payload:{id:event.id,name:"fixture",status:"completed",summary:"done"}}];
    if(event.type==="usage")return [{type:"usage.updated",payload:{inputTokens:2,cachedInputTokens:1,outputTokens:3,final:true}}];
    return [];
  },
};

test("runtime manager detects, launches, normalizes, persists, and allowlists environment", async () => {
  const { persistence, createSession, close } = setup();
  const previousSecret = process.env.VK_RUNTIME_TEST_SECRET;
  process.env.VK_RUNTIME_TEST_SECRET = "must-not-leak";
  try {
    const manager = createRuntimeManager(persistence, { runtimes: [fixtureRuntime] });
    assert.equal(manager.list()[0].available, true);
    const session = createSession();
    await manager.launch({ sessionId: session.id, prompt: "finish" });
    await waitFor(() => persistence.session(session.id).status === "completed");
    assert.equal(persistence.session(session.id).resumeId, "fixture-resume");
    const events = persistence.events(session.runId);
    assert.equal(events.find((event: any) => event.type === "output.delta")?.payload.delta, "safe");
    assert.equal(persistence.repository.usage(session.runId).totalTokens, 5);
    assert.equal(persistence.repository.tools(session.runId)[0].name, "fixture");
  } finally {
    if (previousSecret === undefined) delete process.env.VK_RUNTIME_TEST_SECRET; else process.env.VK_RUNTIME_TEST_SECRET = previousSecret;
    close();
  }
});

test("runtime cancellation terminates the child and reaches cancelled", async () => {
  const { persistence, createSession, close } = setup();
  try {
    const manager = createRuntimeManager(persistence, { runtimes: [fixtureRuntime], killAfterMs: 100 });
    const session = createSession();
    await manager.launch({ sessionId: session.id, prompt: "wait" });
    await waitFor(() => persistence.session(session.id).status === "running");
    await manager.cancel(session.id);
    await waitFor(() => persistence.session(session.id).status === "cancelled");
    assert.equal(manager.active().length, 0);
  } finally { close(); }
});

test("Codex and Claude adapters build resumable commands and normalize structured events", () => {
  const workspace = { root: "/tmp/workspace", permissionMode: "workspace-write", approvalMode: "on-request" };
  assert.deepEqual(codexRuntime.buildArgs({ sessionId: "s", prompt: "continue", resumeId: "thread-1", workspace }).slice(0, 6), ["exec", "--json", "--color", "never", "--skip-git-repo-check", "resume"]);
  assert.ok(claudeRuntime.buildArgs({ sessionId: "s", prompt: "continue", resumeId: "session-1", workspace }).includes("--resume"));
  assert.equal(codexRuntime.parseLine(JSON.stringify({ type: "thread.started", thread_id: "thread-1" }))[0].payload.resumeId, "thread-1");
  assert.equal(claudeRuntime.parseLine(JSON.stringify({ type: "stream_event", session_id: "session-1", event: { delta: { text: "hello" } } })).some((event) => event.type === "output.delta"), true);
});

test("installed Codex and Claude Code runtimes are detectable", { skip: process.env.VK_REAL_RUNTIME_TESTS !== "1" }, () => {
  const { persistence, close } = setup();
  try {
    const detected = createRuntimeManager(persistence).list();
    assert.equal(detected.find((runtime: any) => runtime.id === "codex")?.available, true);
    assert.equal(detected.find((runtime: any) => runtime.id === "claude-code")?.available, true);
  } finally { close(); }
});
