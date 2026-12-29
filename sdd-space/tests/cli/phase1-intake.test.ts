import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

const cli = fileURLToPath(new URL("../../cli/sdd.mjs", import.meta.url));

test("Intake restricts MCP reads to configured sources and requires real evidence before SDD", async (t) => {
  const workspace = mkdtempSync(join(tmpdir(), "sdd-intake-scope-"));
  const client = new Client({ name: "intake", version: "1" });
  t.after(async () => {
    await client.close();
    rmSync(workspace, { recursive: true, force: true });
  });
  const env = { ...process.env, SDD_WORKSPACE: workspace, SDD_DB: join(workspace, "test.sqlite") };
  const source = join(workspace, "source/app");
  mkdirSync(source, { recursive: true });
  writeFileSync(join(source, "index.ts"), "export const limit = 5;");
  writeFileSync(join(source, "untracked.ts"), "private");
  writeFileSync(join(workspace, "outside.ts"), "private");
  symlinkSync(join(workspace, "outside.ts"), join(source, "link.ts"));
  const git = (...args: string[]) => execFileSync("git", args, { cwd: source, encoding: "utf8" });
  git("init", "-q");
  git("add", "index.ts");
  git("-c", "user.name=Test", "-c", "user.email=test@example.org", "commit", "-qm", "fixture");
  const hook = (prompt: string) =>
    JSON.parse(
      JSON.parse(
        execFileSync(process.execPath, [cli, "agent-hooks", "dispatch", "--harness", "codex"], {
          cwd: workspace,
          env: { ...env, SDD_AGENT_WORKFLOW: "work" },
          encoding: "utf8",
          input: JSON.stringify({ hook_event_name: "UserPromptSubmit", prompt, session_id: "intake" }),
        }),
      ).hookSpecificOutput.additionalContext,
    );
  const { run_id, intake_id } = hook("Implement inventory limits");
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: [fileURLToPath(new URL("../../sdd/mcp.mjs", import.meta.url)), "--workspace"],
      cwd: workspace,
      env,
    }),
  );
  const call = (name: string, args: object) => client.callTool({ name, arguments: { run_id, ...args } });
  const advance = () => call("workflow_run_transition", { command_id: "finish", expected_revision: 1 });
  for (const path of [
    "outside.ts",
    "source/app/link.ts",
    "../outside.ts",
    "source/app/untracked.ts",
    "source/app/.git/config",
  ]) {
    assert.equal((await call("read_code_mcp", { path })).isError, true, path);
  }
  assert.equal((await advance()).isError, true);
  assert.equal((await call("query_engine_state", {})).isError, undefined);
  assert.equal(
    (await call("query_knowledge_graph", { query: "inventory limits", view: "current" })).isError,
    undefined,
  );
  assert.equal((await advance()).isError, true);
  const read = await call("read_code_mcp", { path: "source/app/index.ts" });
  assert.equal(JSON.parse(read.content[0].text).commit, git("rev-parse", "HEAD").trim());
  const create = () => call("ticket_create", { type: "task", title: "Inventory limits" });
  assert.equal((await create()).isError, true);
  const result = await advance();
  assert.equal(result.isError, undefined, result.content[0].text);
  assert.deepEqual(await advance(), result);
  const resumed = hook(`Resume ${run_id}`);
  assert.equal(resumed.phase, "sdd");
  assert.equal(resumed.artifact.kind, "intake_summary");
  assert.equal(resumed.artifact.payload.code_refs[0].path, "source/app/index.ts");
  assert.equal(resumed.artifact.payload.request_type, "new");
  assert.equal((await call("workflow_run_transition", { command_id: "skip", expected_revision: 2 })).isError, true);
  assert.equal((await create()).isError, true);
  execFileSync(process.execPath, [cli, "agent-intake", "confirm", intake_id, "standalone"], { cwd: workspace, env });
  const created = await create();
  assert.equal(created.isError, undefined, created.content[0].text);
  const ticket = JSON.parse(created.content[0].text);
  assert.equal(hook("Resume SDD-" + ticket.id).run_id, run_id);
  const group = JSON.parse(
    execFileSync(process.execPath, [cli, "ticket", "create", "--type", "group", "--title", "Another group", "--json"], {
      cwd: workspace,
      env,
      encoding: "utf8",
    }),
  );
  assert.equal(
    (await client.callTool({ name: "link_epic_group", arguments: { id: ticket.id, group_id: group.id } })).isError,
    true,
  );
  assert.equal((await create()).isError, true);
});

test("phase 1 intake compacts lookup, knowledge graph, and code refs into IntakeSummary", () => {
  const workspace = mkdtempSync(join(tmpdir(), "sdd-phase1-intake-"));
  try {
    const payload = JSON.stringify({
      hook_event_name: "UserPromptSubmit",
      prompt: "Build a new intake capability",
      session_id: "phase1",
    });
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
    const context = JSON.parse(JSON.parse(output).hookSpecificOutput.additionalContext);
    assert.equal(context.phase, "intake");
    assert.equal(context.artifact?.kind, "intake_summary", "intake-summary-compaction-missing");
    assert.ok(Array.isArray(context.artifact?.source_refs));
    assert.ok(context.allowed_tools?.includes("ask_user"));
  } finally {
    rmSync(workspace, { recursive: true, force: true });
  }
});

test("a confirmed group-creation choice binds one parent and supports retries", async (t) => {
  const { createWorkspaceMcp } = await import("../../sdd/interfaces/mcp-workspace.mjs");
  const { InMemoryTransport } = await import("@modelcontextprotocol/sdk/inMemory.js");
  const { openWorkspaceDatabase } = await import("../../sdd/persistence/workspace-database.ts");
  const { openWorkflowRun, appendWorkflowArtifact, transitionWorkflowRun } =
    await import("../../sdd/persistence/workflow-run-repository.ts");
  const workspace = mkdtempSync(join(tmpdir(), "sdd-group-choice-"));
  const db = openWorkspaceDatabase(join(workspace, "workspace.sqlite"));
  const run = openWorkflowRun(db, "a".repeat(64));
  const artifact = appendWorkflowArtifact(db, run.id, "intake", "intake_summary", {
    clarification_decisions: [
      { question: "Select scope", answer: "create-group", actor: "user", decided_at: "2026-12-30T00:00:00Z" },
    ],
  });
  transitionWorkflowRun(db, run.id, "intake", 1, artifact);
  const server = createWorkspaceMcp(db);
  const client = new Client({ name: "group-choice", version: "1" });
  const [connection, peer] = InMemoryTransport.createLinkedPair();
  t.after(async () => {
    await client.close();
    await server.close();
    db.close();
    rmSync(workspace, { recursive: true, force: true });
  });
  await Promise.all([client.connect(connection), server.connect(peer)]);
  const create = () =>
    client.callTool({ name: "workflow_group_create", arguments: { run_id: run.id, title: "Inventory" } });
  const parent = await create();
  assert.equal(parent.isError, undefined, "group-creation-choice-missing: " + parent.content[0].text);
  const group = JSON.parse(parent.content[0].text);
  assert.equal(group.type, "group");
  assert.equal(JSON.parse((await create()).content[0].text).id, group.id);
  const child = await client.callTool({
    name: "ticket_create",
    arguments: {
      run_id: run.id,
      parent_id: group.id,
      type: "task",
      title: "Inventory audit",
    },
  });
  assert.equal(child.isError, undefined, child.content[0].text);
  assert.equal(JSON.parse(child.content[0].text).parent_id, group.id);
});
