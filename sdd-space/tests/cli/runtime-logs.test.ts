import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { test } from "node:test";
import assert from "node:assert/strict";
import { openWorkspaceDatabase } from "../../sdd/persistence/workspace-database.ts";

test("runtime log retention keeps the latest ten thousand entries across bursts", () => {
  const db = openWorkspaceDatabase(":memory:");
  try {
    assert.ok(db.prepare("SELECT 1 FROM sqlite_schema WHERE name='runtime_logs'").get(), "missing log storage");
    db.exec(`WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<12001)
      INSERT INTO runtime_logs(source,event,outcome,duration_ms) SELECT 'codex','prompt','injected',1 FROM n`);
    const row = db.prepare("SELECT count(*) n, min(id) oldest,max(id) newest FROM runtime_logs").get();
    assert.deepEqual({ ...row }, { n: 10000, oldest: 2002, newest: 12001 });
  } finally {
    db.close();
  }
});

test("a mismatched native tool stays denied even if the log database cannot open", (t) => {
  const root = mkdtempSync(join(tmpdir(), "sdd-denied-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const result = spawnSync(
    process.execPath,
    [fileURLToPath(new URL("../../cli/sdd.mjs", import.meta.url)), "agent-hooks", "dispatch", "--harness", "codex"],
    {
      env: {
        PATH: process.env.PATH,
        HOME: root,
        SDD_WORKSPACE: root,
        SDD_DB: root,
        SDD_AGENT_TICKET_ID: "42",
        SDD_ASSIGNMENT_TOKEN: "A".repeat(43),
      },
      cwd: root,
      encoding: "utf8",
      input: JSON.stringify({
        hook_event_name: "PreToolUse",
        tool_name: "mcp__sdd_workspace__ticket_move",
        tool_input: { id: 43, status: "in_progress" },
      }),
    },
  );
  assert.equal(result.status, 0, result.stderr);
  assert.equal(JSON.parse(result.stdout).hookSpecificOutput.permissionDecision, "deny");
});

test("a full runtime response stays out of the feed and expires with its event", async () => {
  const logs = await import("../../sdd/persistence/runtime-logs.ts");
  const db = openWorkspaceDatabase(":memory:");
  try {
    const output = { modifiedTransformedPrompt: "đ".repeat(20000) + " Bearer sample-test-value" };
    logs.recordRuntimeLog(db, performance.now(), { source: "copilot", event: "prompt", outcome: "injected", output });
    const [row] = logs.runtimeLogPage(db, 0).events;
    assert.equal(Object.hasOwn(row, "output"), false);
    assert.deepEqual(logs.runtimeLogDetail(db, Number(row.id)), { output });
    db.exec("INSERT INTO runtime_logs(id,source,event,outcome,duration_ms) VALUES(10001,'mcp','ticket_get','ok',1)");
    assert.equal(logs.runtimeLogDetail(db, Number(row.id)), undefined);
    assert.deepEqual(logs.runtimeLogDetail(db, 10001), { output: null });
  } finally {
    db.close();
  }
});
