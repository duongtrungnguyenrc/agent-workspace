import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { benchmarkConflicts } from "../../../sdd/evaluation/conflict-benchmark.ts";

const golden = readFileSync(new URL("../../../sdd/evaluation/conflict-golden.json", import.meta.url), "utf8");

test("the deterministic conflict detector is measured against frozen independent claim and evidence labels", () => {
  const development = benchmarkConflicts(golden, "development");
  const evaluation = benchmarkConflicts(golden, "evaluation");
  assert.equal(development.datasetHash, evaluation.datasetHash);
  assert.equal(development.ruleHash, evaluation.ruleHash);
  assert.equal(development.corpusHash, evaluation.corpusHash);
  assert.equal(development.results.length, 6);
  assert.equal(evaluation.results.length, 12);
  const developmentIds = new Set(development.results.map(({ id }) => id));
  assert.ok(evaluation.results.every(({ id }) => !developmentIds.has(id)));
  assert.deepEqual(development.metrics, {
    tp: 4,
    fp: 0,
    fn: 0,
    tn: 2,
    precision: 1,
    recall: 1,
  });
  assert.deepEqual(evaluation.metrics, {
    tp: 4,
    fp: 0,
    fn: 0,
    tn: 8,
    precision: 1,
    recall: 1,
  });
  for (const item of [...development.results, ...evaluation.results]) {
    const refs = new Map(item.inputs.map((record) => [record.ref.id, record.ref]));
    for (const finding of item.actual) {
      for (const ref of finding.pair) assert.deepEqual(ref, refs.get(ref.id));
      assert.ok(finding.citations.length >= 2);
    }
  }
  for (const category of [
    "intent_intent",
    "intent_implementation",
    "implementation_implementation",
    "claim_evidence",
  ]) {
    assert.equal(evaluation.slices.classification[category].recall, 1);
  }
  assert.equal(evaluation.slices.freshness.restricted.tn, 1);
  assert.equal(evaluation.slices.freshness.superseded.tn, 2);
  assert.equal(evaluation.slices.freshness.stale.tn, 1);
});

test("the benchmark reports false positives and missed exact pairs when labels differ", () => {
  const dataset = JSON.parse(golden);
  const positive = dataset.cases.find((item: { id: string }) => item.id === "approved-delivery-limit");
  positive.conflict = null;
  const negative = dataset.cases.find((item: { id: string }) => item.id === "consistent-implementation");
  negative.conflict = ["decision", "sender"];
  const report = benchmarkConflicts(JSON.stringify(dataset), "evaluation");
  assert.deepEqual(report.metrics, {
    tp: 3,
    fp: 1,
    fn: 1,
    tn: 7,
    precision: 0.75,
    recall: 0.75,
  });
  assert.equal(report.results.find(({ id }) => id === positive.id)?.fp, 1);
  assert.equal(report.results.find(({ id }) => id === negative.id)?.fn, 1);
});
