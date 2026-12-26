import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const cli = fileURLToPath(new URL("../../cli/sdd.mjs", import.meta.url));

test("workspace hook setup preserves other Codex hooks and leaves unmanaged sessions alone", (t) => {
  const cwd = mkdtempSync(join(tmpdir(), "sdd-agent-hooks-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const config = join(cwd, ".codex", "hooks.json");
  const original = { hooks: { SessionStart: [{ hooks: [{ type: "command", command: "existing-hook" }] }] } };
  mkdirSync(join(cwd, ".codex"));
  writeFileSync(config, JSON.stringify(original));
  const env = { PATH: process.env.PATH, SDD_WORKSPACE: cwd, SDD_DB: join(cwd, "must-not-open.sqlite") };
  const run = (...args: string[]) => {
    const result = spawnSync(process.execPath, [cli, "agent-hooks", ...args], { cwd, env, encoding: "utf8" });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout;
  };

  run("install", "--harness", "codex");
  run("install", "--harness", "codex");
  const installed = JSON.parse(readFileSync(config, "utf8"));
  assert.deepEqual(installed.hooks.SessionStart.slice(0, 1), original.hooks.SessionStart);
  assert.equal(installed.hooks.SessionStart.length, 2);
  assert.equal(installed.hooks.SessionStart[1].hooks[0].command, "sdd agent-hooks dispatch --harness codex");
  assert.equal(installed.hooks.UserPromptSubmit[0].hooks[0].command, "sdd agent-hooks dispatch --harness codex");
  assert.equal(run("dispatch", "--harness", "codex"), "");
  assert.equal(existsSync(env.SDD_DB), false);
  run("uninstall", "--harness", "codex");
  assert.deepEqual(JSON.parse(readFileSync(config, "utf8")), original);
});

test("runtime work tickets require delivered graph and tracked source before planning and approval", (t) => {
  const cwd = mkdtempSync(join(tmpdir(), "sdd-plan-intake-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const env = { ...process.env, SDD_WORKSPACE: cwd, SDD_DB: join(cwd, "workspace.sqlite") };
  const run = (args: string[], mode?: string) => spawnSync(process.execPath, [cli, "ticket", ...args, "--json"], {
    cwd, env: { ...env, SDD_AGENT_WORKFLOW: mode }, encoding: "utf8",
  });
  const ok = (args: string[], mode?: string) => {
    const result = run(args, mode);
    assert.equal(result.status, 0, result.stderr);
    return JSON.parse(result.stdout);
  };
  const git = (...args: string[]) => {
    const result = spawnSync("git", ["-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "-c", "commit.gpgSign=false", ...args], { cwd, encoding: "utf8" });
    assert.equal(result.status, 0, result.stderr);
  };
  git("init", "-q");
  writeFileSync(join(cwd, "inventory.mjs"), "export const capacity = 3;\n");
  git("add", "inventory.mjs");
  git("commit", "-qm", "base");
  const { id } = ok(["create", "--type", "task", "--title", "Inventory capacity"], "work");
  const plan = ["update", String(id), "--specification", "Increase inventory capacity", "--execution-plan", "- [ ] Verify increased capacity"];
  assert.match(run(plan).stderr, /planning context/);
  const context = () => ok(["agent-context", String(id), "--role", "planning", "--query", "capacity", "--path", "inventory.mjs"]);
  assert.equal(context().code.content, "export const capacity = 3;\n");
  ok(plan);
  assert.match(run(["approve", String(id)]).stderr, /planning context/);
  context();
  ok(["approve", String(id)]);
  assert.match(run(["move", String(id), "--status", "in_progress"]).stderr, /assignment/);
});

test("native work prompts receive graph intake without opening a database in read-only mode", (t) => {
  const cwd = mkdtempSync(join(tmpdir(), "sdd-agent-intake-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const db = join(cwd, "workspace.sqlite");
  const env = { PATH: process.env.PATH, SDD_WORKSPACE: cwd, SDD_DB: db };
  const run = (args: string[], mode?: string, input?: object) => {
    const result = spawnSync(process.execPath, [cli, ...args], {
      cwd, env: { ...env, SDD_AGENT_WORKFLOW: mode }, encoding: "utf8", input: input && JSON.stringify(input),
    });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout;
  };
  const dispatch = (mode: string, prompt: string) => run(["agent-hooks", "dispatch", "--harness", "claude-code"], mode, {
    hook_event_name: "UserPromptSubmit", session_id: "native-intake-fixture", prompt,
  });
  assert.equal(dispatch("read-only", "Explain inventory"), "");
  assert.equal(existsSync(db), false);
  const ticket = JSON.parse(run(["ticket", "create", "--title", "Inventory capacity", "--json"]));
  const intake = (prompt: string) => JSON.parse(JSON.parse(dispatch("work", prompt)).hookSpecificOutput.additionalContext);
  assert.equal(intake(`Implement SDD-${ticket.id}`).ticket_id, ticket.id);
  assert.ok(intake("Inventory capacity").candidates.some((candidate: { id: number }) => candidate.id === ticket.id));
  assert.deepEqual(intake("unrelated quartz satellites").candidates, []);
});
