import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { benchmarkRetrieval } from "./retrieval-benchmark.ts";

test("the golden retrieval corpus replays separate splits through production SQLite search", () => {
  const labels = readFileSync(
    new URL("./golden.json", import.meta.url),
    "utf8",
  );
  const development = benchmarkRetrieval(labels, "development");
  const heldOut = benchmarkRetrieval(labels, "evaluation");
  assert.equal(development.results.length + heldOut.results.length, 20);
  const developmentIds = new Set(development.results.map(({ id }) => id));
  assert.ok(heldOut.results.every(({ id }) => !developmentIds.has(id)));
  assert.equal(development.datasetHash, heldOut.datasetHash);
  assert.notEqual(development.corpusHash, heldOut.corpusHash);
  for (const report of [development, heldOut]) {
    assert.equal(report.scopeChecksPassed, true);
    assert.equal(report.historicalExclusion, 1);
    assert.equal(report.citationCorrectness, 1);
    assert.equal(report.mandatoryRecall, 1);
    assert.ok(
      report.queryPlan.some((line) =>
        line.includes("sdd_knowledge_fts VIRTUAL TABLE INDEX"),
      ),
    );
  }
});
