import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

test("behavioral run grades the feature, evidence and empty control from paired real MCP responses", (t) => {
  const sandbox = mkdtempSync(join(tmpdir(), "sdd-retrieval-test-"));
  t.after(() => rmSync(sandbox, { recursive: true, force: true }));
  const output = join(sandbox, "run");
  const system = fileURLToPath(new URL("./run-retrieval.mjs", import.meta.url));
  const child = spawnSync(process.execPath, [system, output, "clean", "--behavioral"], {
    timeout: 60_000,
    encoding: "utf8",
  });

  assert.equal(child.status, 0, child.stderr || child.error?.message);
  const { behavioral } = JSON.parse(readFileSync(join(output, "results.json"), "utf8"));
  const trace = readFileSync(join(output, "trace.ndjson"), "utf8").trim().split("\n").map(JSON.parse);
  const first = behavioral.cases.find(({ id }) => id === "named-reference");
  assert.equal(first.arms.taskParent.featureRank, 1);
  assert.equal(first.arms.taskParent.firstEvidenceRank, null);
  assert.ok(first.arms.untyped.firstEvidenceRank <= 2 && first.arms.untyped.firstEvidenceRank !== null);
  const calls = [first.arms.untyped, first.arms.taskParent].map(({ seq }) => trace.find((row) => row.seq === seq));
  assert.deepEqual(calls[1].arguments, { ...calls[0].arguments, parent_for: "task" });
  const control = behavioral.cases.find(({ id }) => id === "no-match");
  for (const arm of Object.values(control.arms)) {
    assert.equal(arm.returned, 0);
    assert.equal(arm.parentSuggestion, null);
    assert.equal(arm.ndcgAt8, null);
  }
});

test("intake replay treats inferred scope as pending and ranked candidates as no evidence", (t) => {
  const sandbox = mkdtempSync(join(tmpdir(), "sdd-intake-test-"));
  t.after(() => rmSync(sandbox, { recursive: true, force: true }));
  const output = join(sandbox, "run");
  const system = fileURLToPath(new URL("./run-retrieval.mjs", import.meta.url));
  const child = spawnSync(process.execPath, [system, output, "clean", "--intake"], {
    timeout: 60_000,
    encoding: "utf8",
  });
  assert.equal(child.status, 0, child.stderr || child.error?.message);
  const { intake, intakeRecovery } = JSON.parse(readFileSync(join(output, "results.json"), "utf8"));
  const generic = intake.find(({ id }) => id === "generic-scope");
  assert.ok(generic.candidates.length > 0);
  assert.equal(generic.bound, false);
  assert.equal(generic.evidenceDelivered, false);
  assert.equal(generic.decision.action, "confirm-scope");
  const empty = intake.find(({ id }) => id === "no-match");
  assert.deepEqual(empty.candidates, []);
  assert.equal(empty.decision.action, "request-scope");
  assert.ok(
    intake.every(({ pass }) => pass),
    JSON.stringify(intake.filter(({ pass }) => !pass)),
  );
  assert.equal(intakeRecovery?.pass, true, JSON.stringify(intakeRecovery));
});

test("planning replay proves exact document delivery and rejects incomplete handoffs", (t) => {
  const sandbox = mkdtempSync(join(tmpdir(), "sdd-planning-test-"));
  t.after(() => rmSync(sandbox, { recursive: true, force: true }));
  const output = join(sandbox, "run");
  const child = spawnSync(
    process.execPath,
    [fileURLToPath(new URL("./run-retrieval.mjs", import.meta.url)), output, "dense-resolved", "--planning"],
    { timeout: 90000, encoding: "utf8" },
  );
  assert.equal(child.status, 0, child.stderr || child.error?.message);
  const { planning } = JSON.parse(readFileSync(join(output, "results.json"), "utf8"));
  assert.equal(planning.exactDocuments, 3, "RH-02-D: revision IDs alone must not count as evidence");
  assert.equal(planning.checks.incompleteWriteDenied, true);
  assert.equal(planning.checks.incompleteApprovalDenied, true);
  assert.equal(planning.checks.tailWriteDenied, true);
  assert.equal(planning.checks.tailApprovalDenied, true);
  assert.ok(Object.values(planning.checks).every(Boolean), JSON.stringify(planning));
});
