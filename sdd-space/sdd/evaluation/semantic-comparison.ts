import { createHash } from "node:crypto";
import { performance } from "node:perf_hooks";
import { z } from "zod";
import { retrievalCorpus } from "./corpus.ts";
import { benchmarkRetrieval, loadRetrievalSplit } from "./retrieval-benchmark.ts";

function cosine(a: number[], b: number[]) {
  if (!a?.length || a.length !== b?.length) return 0;
  let dot = 0;
  let left = 0;
  let right = 0;
  for (let index = 0; index < a.length; index += 1) {
    dot += a[index] * b[index];
    left += a[index] * a[index];
    right += b[index] * b[index];
  }
  if (!left || !right) return 0;
  return Number((dot / (Math.sqrt(left) * Math.sqrt(right))).toFixed(6));
}

const text = z.string().min(1);
const hash = z.string().regex(/^[a-f0-9]{64}$/);
const vector = z.array(z.number()).min(1).max(4096);
const embeddingArtifact = z.strictObject({
  version: z.literal(1),
  model: text,
  modelRevision: text,
  split: z.enum(["development", "evaluation"]),
  datasetHash: hash,
  corpusHash: hash,
  inputHash: hash,
  dimensions: z.int().min(1).max(4096),
  scenarios: z.record(text, z.strictObject({ query: vector, observations: z.record(text, vector) })),
});

export function exportEmbeddingInput(datasetJson: string, split: "development" | "evaluation") {
  const { datasetHash, corpusHash, scenarios } = loadRetrievalSplit(datasetJson, split);
  const inputs = Object.fromEntries(
    scenarios.map(({ id, request }) => {
      const observations = retrievalCorpus[id];
      if (!Object.hasOwn(retrievalCorpus, id) || !Array.isArray(observations)) {
        throw new Error(`No independent retrieval corpus for ${id}`);
      }
      return [
        id,
        {
          query: request,
          observations: Object.fromEntries(observations.map(({ id, statement }) => [id, statement])),
        },
      ];
    }),
  );
  return {
    version: 1,
    split,
    datasetHash,
    corpusHash,
    inputHash: createHash("sha256").update(JSON.stringify(inputs)).digest("hex"),
    scenarios: inputs,
  };
}

function assertKeys(actual: object, expected: string[], name: string) {
  const keys = Object.keys(actual);
  if (keys.length !== expected.length || expected.some((id) => !Object.hasOwn(actual, id))) {
    throw new Error(`Embedding artifact keys do not match ${name}`);
  }
}

export function compareSemanticRetrieval(
  datasetJson: string,
  split: "development" | "evaluation",
  embeddingJson: string,
) {
  const artifact = embeddingArtifact.parse(JSON.parse(embeddingJson));
  const inputs = exportEmbeddingInput(datasetJson, split);
  if (
    artifact.split !== split ||
    artifact.datasetHash !== inputs.datasetHash ||
    artifact.corpusHash !== inputs.corpusHash ||
    artifact.inputHash !== inputs.inputHash
  ) {
    throw new Error("Embedding artifact does not match the frozen split and corpus");
  }
  const { scenarios } = loadRetrievalSplit(datasetJson, split);
  const baseline = benchmarkRetrieval(datasetJson, split);
  assertKeys(
    artifact.scenarios,
    scenarios.map(({ id }) => id),
    split,
  );
  const timings: number[] = [];
  const results = scenarios.map((scenario) => {
    const { query, observations } = artifact.scenarios[scenario.id];
    const corpus = retrievalCorpus[scenario.id];
    assertKeys(
      observations,
      corpus.map(({ id }) => id),
      scenario.id,
    );
    if (
      [query, ...Object.values(observations)].some(
        (values) => values.length !== artifact.dimensions || !values.some((value) => value !== 0),
      )
    ) {
      throw new Error(`Invalid embedding dimensions or zero vector in ${scenario.id}`);
    }
    const rank = () =>
      corpus
        .map((item) => ({ item, score: cosine(query, observations[item.id]) }))
        .filter(({ score }) => score > 0)
        .sort((a, b) => b.score - a.score || a.item.id.localeCompare(b.item.id));
    for (let index = 0; index < baseline.samplesPerScenario; index++) {
      const start = performance.now();
      rank();
      timings.push(performance.now() - start);
    }
    const ranked = rank();
    const rawTop = ranked.slice(0, baseline.topK);
    const selected = ranked.filter(({ item }) => !item.supersededBy).slice(0, baseline.topK);
    const current = scenario.facts.filter(({ freshness }) => freshness === "current");
    const cited = new Map(current.map((fact) => [fact.id, fact]));
    const hits = selected.filter(({ item }) => cited.has(item.id));
    return {
      id: scenario.id,
      expected: current.length,
      returned: selected.length,
      hits: hits.length,
      correctlyCited: hits.filter(({ item }) => {
        const fact = cited.get(item.id);
        return item.source === fact?.source && item.upstream === fact.revision;
      }).length,
      supersededBeforeFiltering: rawTop.filter(({ item }) => item.supersededBy).length,
      matches: selected.map(({ item, score }) => ({
        id: item.id,
        source: item.source,
        revision: item.upstream,
        score,
      })),
    };
  });
  const total = (key: "expected" | "returned" | "hits" | "correctlyCited" | "supersededBeforeFiltering") =>
    results.reduce((sum, row) => sum + row[key], 0);
  const ratio = (numerator: number, denominator: number) => (denominator ? numerator / denominator : null);
  timings.sort((a, b) => a - b);
  return {
    baseline,
    candidate: {
      model: artifact.model,
      modelRevision: artifact.modelRevision,
      inputHash: artifact.inputHash,
      dimensions: artifact.dimensions,
      artifactHash: createHash("sha256").update(embeddingJson).digest("hex"),
      artifactBytes: Buffer.byteLength(embeddingJson),
      recall: ratio(total("hits"), total("expected")),
      precision: ratio(total("hits"), total("returned")),
      citationCorrectness: ratio(total("correctlyCited"), total("hits")),
      supersededBeforeFiltering: total("supersededBeforeFiltering"),
      rankingOnlyP95Milliseconds: timings[Math.ceil(timings.length * 0.95) - 1],
      results,
    },
  };
}
