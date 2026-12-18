import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  renameSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { parse, stringify } from "yaml";
import { compileWorkflow } from "../../../sdd/application/compile-workflow.ts";
import { compileWorkflowCondition } from "../../../sdd/application/workflow-conditions.ts";
import { loadProjectConfig } from "../../../sdd/filesystem/project-config.ts";
import { initProject } from "../../../sdd/filesystem/init-project.ts";

const cli = fileURLToPath(new URL("../../../sdd/cli.mjs", import.meta.url));

function scratch() {
  return mkdtempSync(join(tmpdir(), "sdd-project-config-"));
}

test("the real SDD CLI initializes local SQLite and verifies the same bundle from nested folders", (t) => {
  const root = scratch();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const db = join(root, "workspace.sqlite");
  const run = (cwd: string, ...args: string[]) =>
    spawnSync(process.execPath, [cli, ...args, "--json"], {
      cwd,
      encoding: "utf8",
      env: { ...process.env, SDD_DB: db },
    });

  const initialized = run(root, "init", "--project", "local-test");
  assert.equal(initialized.status, 0, initialized.stderr);
  const ready = JSON.parse(initialized.stdout);
  assert.equal(ready.valid, true);
  assert.equal(ready.project, "local-test");
  assert.ok(existsSync(db));
  const nested = join(root, "deep");
  mkdirSync(nested);
  const checked = run(nested, "validate-config");
  assert.equal(checked.status, 0, checked.stderr);
  assert.deepEqual(JSON.parse(checked.stdout), ready);
  assert.equal(run(root, "init").status, 2);
  assert.deepEqual(JSON.parse(run(root, "validate-config").stdout), ready);
});

test("malformed, oversized, and aliased YAML fail with safe diagnostics", (t) => {
  const root = scratch();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  initProject(root, { id: "config", name: "Config" }, () => {});
  const directory = join(root, ".sdd");
  const manifest = join(directory, "project.yaml");
  const original = readFileSync(manifest, "utf8");

  writeFileSync(manifest, "schemaVersion: 0\nschemaVersion: 0\n");
  const duplicate = loadProjectConfig(root);
  assert.equal(duplicate.bundle, undefined);
  assert.equal(duplicate.diagnostics[0].line, 2);

  writeFileSync(manifest, `${original}\ntest: &key true\nother: *key\n`);
  assert.match(loadProjectConfig(root).diagnostics[0].message, /alias/);
  writeFileSync(manifest, " ".repeat(256 * 1024 + 1));
  assert.match(loadProjectConfig(root).diagnostics[0].message, /limit/);

  const secret = "sk-test-000001111122222";
  writeFileSync(manifest, `${original}\nprivateKey: ${secret}\n`);
  const sensitive = loadProjectConfig(root);
  assert.match(sensitive.diagnostics[0].message, /secrets/);
  assert.ok(!JSON.stringify(sensitive).includes(secret));

  const miss = parse(original);
  miss.repositories[0].technologyProfile = "missing-profile";
  writeFileSync(manifest, stringify(miss));
  assert.deepEqual(loadProjectConfig(root).diagnostics[0].path, ["repositories", 0, "technologyProfile"]);
});

test("configuration rejects a linked workspace directory", (t) => {
  const root = scratch();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  initProject(root, { id: "config", name: "Config" }, () => {});
  const directory = join(root, ".sdd");
  const target = join(root, "config-target");
  renameSync(directory, target);
  symlinkSync(target, directory, process.platform === "win32" ? "junction" : "dir");
  assert.match(loadProjectConfig(root).diagnostics[0].message, /non-symlinked/);
});

test("configuration rejects a symlinked workflow file", (t) => {
  const root = scratch();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  initProject(root, { id: "config", name: "Config" }, () => {});
  const workflow = join(root, ".sdd", "workflows", "ticket-to-delivery.yaml");
  const outside = join(root, "alternative.yaml");
  renameSync(workflow, outside);
  try {
    symlinkSync(outside, workflow, "file");
  } catch (error) {
    if (process.platform === "win32" && (error as NodeJS.ErrnoException).code === "EPERM") {
      t.skip("Windows account lacks permission to create file symlinks");
      return;
    }
    throw error;
  }
  assert.match(loadProjectConfig(root).diagnostics[0].message, /non-symlinked/);
});

test("workflow compiler checks effect approval paths and bounded CEL flags", (t) => {
  const root = scratch();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const { bundle } = initProject(root, { id: "config", name: "Config" }, () => {});
  assert.ok(bundle);
  const definition = structuredClone(bundle.workflows[0].definition);
  assert.ok(compileWorkflow("example.yaml", definition).compiled);
  const condition = compileWorkflowCondition("approvalAccepted && !changesRequested");
  const flags = {
    approvalAccepted: true,
    changesRequested: false,
    verificationPassed: false,
    contextReady: false,
  };
  assert.equal(condition(flags), true);
  assert.equal(condition({ ...flags, changesRequested: true }), false);
  for (const expression of [
    "secret",
    "contextReady.exists(x, true)",
    "approvalAccepted(",
    "(".repeat(40) + "true" + ")".repeat(40),
  ]) {
    assert.throws(() => compileWorkflowCondition(expression));
  }
  const gate = definition.steps.find((step) => step.id === "approve");
  assert.ok(gate);
  gate.transitions[1].to = "execute";
  const bypass = compileWorkflow("example.yaml", definition);
  assert.ok(bypass.diagnostics.some(({ message }) => message.includes("human approval")));
  assert.equal(bypass.compiled, undefined);
});
