import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { retrievalCorpus } from "../../../sdd/evaluation/corpus.ts";
import { benchmarkRetrieval } from "../../../sdd/evaluation/retrieval-benchmark.ts";
import { datasetSchema } from "../../../sdd/evaluation/score.ts";
import { compareSemanticRetrieval, exportEmbeddingInput } from "../../../sdd/evaluation/semantic-comparison.ts";

test("the golden retrieval corpus replays separate splits through production SQLite search", () => {
  const labels = readFileSync(new URL("../../../sdd/evaluation/golden.json", import.meta.url), "utf8");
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
    assert.equal(report.provenanceCoverage, 1);
    assert.equal(report.mandatoryRecall, 1);
    assert.equal(report.falseBlocking, 0);
    assert.equal(
      report.hybridPrecision,
      report.results.reduce((sum, row) => sum + row.hybridHits, 0) /
        report.results.reduce((sum, row) => sum + row.hybridReturned, 0),
    );
    assert.ok(report.queryPlan.some((line) => line.includes("sdd_knowledge_fts VIRTUAL TABLE INDEX")));
  }
});

test("the retrieval benchmark rejects labels for unavailable source revisions", () => {
  const labels = datasetSchema.parse(
    JSON.parse(readFileSync(new URL("../../../sdd/evaluation/golden.json", import.meta.url), "utf8")),
  );
  const scenario = labels.cases.find(({ split }) => split === "evaluation");
  assert.ok(scenario);
  scenario.facts[0].revision = "unavailable-revision";
  assert.throws(() => benchmarkRetrieval(JSON.stringify(labels), "evaluation"), /Unreachable oracle citation/);
});

test("offline vectors are scoped to the frozen split and stale candidates are filtered", () => {
  const labels = readFileSync(new URL("../../../sdd/evaluation/golden.json", import.meta.url), "utf8");
  const split = "evaluation";
  const input = exportEmbeddingInput(labels, split);
  assert.deepEqual(exportEmbeddingInput(labels, split), input);
  const fixture = datasetSchema.parse(JSON.parse(labels)).cases;
  for (const scenario of fixture) {
    if (scenario.split !== split) {
      assert.equal(Object.hasOwn(input.scenarios, scenario.id), false);
      continue;
    }
    assert.deepEqual(input.scenarios[scenario.id], {
      query: scenario.request,
      observations: Object.fromEntries(retrievalCorpus[scenario.id].map(({ id, statement }) => [id, statement])),
    });
  }
  const artifact = {
    version: 1,
    model: "fixture-vectors",
    modelRevision: "1",
    split,
    datasetHash: input.datasetHash,
    corpusHash: input.corpusHash,
    inputHash: input.inputHash,
    dimensions: 2,
    scenarios: Object.fromEntries(
      Object.keys(input.scenarios).map((id) => [
        id,
        {
          query: [1, 0],
          observations: Object.fromEntries(retrievalCorpus[id].map((item) => [item.id, [1, 0]])),
        },
      ]),
    ),
  };
  const report = compareSemanticRetrieval(labels, split, JSON.stringify(artifact));
  assert.equal(report.baseline.mandatoryRecall, 1);
  assert.equal(report.candidate.citationCorrectness, 1);
  assert.ok(report.candidate.supersededBeforeFiltering > 0);
  for (const result of report.candidate.results) {
    assert.ok(
      result.matches.every(({ id }) => retrievalCorpus[result.id].some((item) => item.id === id && !item.supersededBy)),
    );
  }
  assert.throws(
    () => compareSemanticRetrieval(labels, split, JSON.stringify({ ...artifact, inputHash: "0".repeat(64) })),
    /does not match the frozen split and corpus/,
  );
  artifact.scenarios[Object.keys(input.scenarios)[0]].observations["foreign-id"] = [1, 0];
  assert.throws(() => compareSemanticRetrieval(labels, split, JSON.stringify(artifact)), /artifact keys do not match/);
});
