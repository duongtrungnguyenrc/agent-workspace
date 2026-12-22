import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { datasetSchema, evaluateContext } from "../../../sdd/evaluation/score.ts";

const json = readFileSync(new URL("../../../sdd/evaluation/golden.json", import.meta.url), "utf8");

test("offline evaluation separates the holdout and detects stale or incorrect citations", () => {
  const { cases } = datasetSchema.parse(JSON.parse(json));
  const [holdout] = cases.filter((entry) => entry.split === "evaluation");
  const facts = holdout.facts.map(({ truth, path, ...fact }) => fact);
  facts[1] = { ...facts[1], freshness: "current", revision: "worker-r10" };
  const input = { [holdout.id]: { facts, missing: [] } };
  const report = evaluateContext(json, "evaluation", input);
  assert.deepEqual(evaluateContext(json, "evaluation", input), report);
  assert.equal(report.results.length, 7);
  assert.deepEqual(report.results[0], {
    id: holdout.id,
    mandatoryRecall: 1,
    precision: 1,
    provenanceCoverage: 0.5,
    citationCorrectness: 0.5,
    freshnessAccuracy: 0.5,
    conflictRecall: null,
    falseBlocking: 0,
    missingRecall: 0,
  });

  const development = evaluateContext(json, "development", input);
  assert.equal(development.results.length, 13);
  assert.equal(development.results[0].mandatoryRecall, 0);
});
