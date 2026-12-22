import assert from "node:assert/strict";
import { test } from "node:test";
import { executedTddCycle, tddCycle } from "../../../sdd/contracts/tdd-cycle.ts";

const fingerprint = "a".repeat(64);
const snapshot = (digit: string) => digit.repeat(64);
const red = {
  phase: "red",
  sourceSnapshot: snapshot("b"),
  testFingerprint: fingerprint,
  report: { cases: [{ id: "empty", outcome: "failed", failure: "assertion" }] },
};
const green = {
  phase: "green",
  sourceSnapshot: snapshot("c"),
  testFingerprint: fingerprint,
  report: { cases: [{ id: "empty", outcome: "passed" }] },
};
const refactor = { ...green, phase: "refactor", sourceSnapshot: snapshot("d") };
const cycle = { criterionId: "AC-1", testId: "empty", runs: [red, green, refactor] };

test("a behavioral TDD cycle establishes Red before Green and stays green after refactoring", () => {
  assert.equal(tddCycle.safeParse(cycle).success, true);
  for (const runs of [
    [green, red, refactor],
    [red, green],
    [{ ...red, report: { cases: [{ id: "empty", outcome: "failed", failure: "runner" }] } }, green, refactor],
    [red, { ...green, testFingerprint: snapshot("e") }, refactor],
    [red, { ...green, sourceSnapshot: red.sourceSnapshot }, refactor],
    [red, green, { ...refactor, report: { cases: [{ id: "other", outcome: "passed" }] } }],
    [red, green, { ...refactor, report: { cases: [{ id: "empty", outcome: "skipped" }] } }],
  ])
    assert.equal(tddCycle.safeParse({ ...cycle, runs }).success, false);
});

test("a cycle cannot drop a passing regression case between Red and Green", () => {
  const baseline = {
    ...red,
    report: { cases: [...red.report.cases, { id: "existing-behavior", outcome: "passed" }] },
  };
  assert.equal(executedTddCycle.safeParse({ ...cycle, runs: [baseline, green, refactor] }).success, false);
});
