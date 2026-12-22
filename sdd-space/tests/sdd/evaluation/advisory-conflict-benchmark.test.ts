import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { benchmarkAdvisoryConflicts } from "../../../sdd/evaluation/advisory-conflict-benchmark.ts";

const golden = readFileSync(new URL("../../../sdd/evaluation/advisory-conflict-golden.json", import.meta.url), "utf8");

test("advisory sensitivity is tuned on frozen development labels and evaluated at the selected threshold", () => {
  const report = benchmarkAdvisoryConflicts(golden);
  assert.equal(report.selection.minimumScore, 75);
  assert.equal(report.selection.sweep.length, 8);
  assert.equal(report.development.cases, 10);
  assert.equal(report.evaluation.cases, 14);
  const developmentIds = new Set(report.development.results.map(({ id }) => id));
  assert.ok(report.evaluation.results.every(({ id }) => !developmentIds.has(id)));
  assert.equal(report.development.advisory.precision, 5 / 6);
  assert.equal(report.development.advisory.recall, 5 / 6);
  assert.deepEqual(report.evaluation.baselineReview, {
    tp: 1,
    fp: 0,
    fn: 7,
    tn: 8,
    precision: 1,
    recall: 1 / 8,
  });
  assert.deepEqual(report.evaluation.combinedReview, {
    tp: 5,
    fp: 2,
    fn: 3,
    tn: 6,
    precision: 5 / 7,
    recall: 5 / 8,
  });
  assert.deepEqual(report.evaluation.falsePositiveReasons, {
    "equivalent values in different units": 1,
    "different endpoint": 1,
  });
  assert.deepEqual(report.evaluation.falseNegativeReasons, {
    "below selected threshold": 3,
  });
  assert.equal(report.evaluation.classificationSlices.claim_evidence.combined.tp, 1);
  assert.equal(report.development.classificationSlices.intent_intent.combined.tp, 1);
  for (const split of [report.development, report.evaluation]) {
    assert.equal(split.blockingStable, true);
    assert.equal(split.blocking.precision, 1);
    assert.equal(split.blocking.recall, 1);
    assert.equal(split.externalModelRequests, 0);
    assert.equal(split.latency.baseline.samples, split.cases * 10);
    for (const band of split.scoreBands) {
      assert.equal(band.observedRelevance, band.relevant / band.count);
      assert.ok(band.wilson95[0] >= 0);
      assert.ok(band.wilson95[1] <= 1);
    }
    for (const result of split.results) {
      const pins = new Map(result.inputs.map(({ ref }) => [ref.id, ref]));
      const sources = new Map(result.sources.map(({ ref }) => [ref.contentHash, ref]));
      for (const item of result.ranked) {
        assert.equal(item.sensitivity.minimumScore, 75);
        assert.ok(item.rankScore >= 75);
        assert.deepEqual(item.claim, pins.get(item.claim.id));
        const other = item.kind === "incompatible_claim_values" ? item.conflictingClaim : item.evidence;
        assert.deepEqual(other, pins.get(other.id));
        for (const { snapshot } of item.citations) assert.deepEqual(snapshot, sources.get(snapshot.contentHash));
      }
    }
  }
});

test("changing only a holdout label cannot change development threshold selection", () => {
  const original = benchmarkAdvisoryConflicts(golden);
  const data = JSON.parse(golden);
  data.cases.find(({ id }: { id: string }) => id === "evaluation-unit-mapping").pairs[0].label = "review";
  const changed = benchmarkAdvisoryConflicts(JSON.stringify(data));
  assert.notEqual(changed.datasetHash, original.datasetHash);
  assert.deepEqual(changed.selection, original.selection);
  assert.deepEqual(changed.development.advisory, original.development.advisory);
  assert.equal(changed.evaluation.advisory.tp, original.evaluation.advisory.tp + 1);
  assert.equal(changed.evaluation.advisory.fp, original.evaluation.advisory.fp - 1);
});
