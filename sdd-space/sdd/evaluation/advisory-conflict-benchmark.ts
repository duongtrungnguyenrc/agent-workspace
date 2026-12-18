import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { performance } from "node:perf_hooks";
import type { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import { hashJson } from "../application/content-hash.ts";
import type { revisionRef } from "../contracts/v0.ts";
import type { ConflictCandidate } from "../contracts/conflict-candidates.ts";
import {
  advisoryConflictRuleVersion,
  conflictRuleVersion,
  createAdvisoryConflictRanker,
  createKnowledgeConflictDetector,
} from "../persistence/knowledge-conflicts.ts";
import { advisoryConflictCorpus } from "./advisory-conflict-corpus.ts";
import { createConflictFixtureDatabase, seedConflictCase, totals } from "./conflict-benchmark.ts";

const splitSchema = z.enum(["development", "evaluation"]);
const category = z.enum(["intent_intent", "intent_implementation", "implementation_implementation", "claim_evidence"]);
const labeledPair = z.strictObject({
  pair: z.tuple([z.string(), z.string()]),
  class: category,
  label: z.enum(["review", "blocking", "none"]),
  reason: z.string().optional(),
});
const caseLabel = z.strictObject({
  id: z.string(),
  split: splitSchema,
  pairs: z.array(labeledPair).min(1),
});
const datasetSchema = z.strictObject({
  version: z.literal(1),
  cases: z.array(caseLabel).min(1),
});

type Ref = z.output<typeof revisionRef>;
type Pair = { classification: z.output<typeof category>; pair: Ref[] };
type Expected = Pair & {
  label: z.output<typeof labeledPair>["label"];
  reason?: string;
};
type Prediction = Pair & {
  ref: Ref;
  citations: { snapshot: Ref; locator: string }[];
};
const thresholds = [0, 50, 60, 65, 75, 80, 90, 100];
const maxCandidates = 20;
const samples = 10;

function pairKey(item: Pair) {
  return hashJson({
    classification: item.classification,
    pair: item.pair.map((ref) => hashJson(ref)).sort(),
  });
}

function advisoryPrediction(candidate: ConflictCandidate): Prediction {
  return {
    classification: candidate.classification,
    pair: [
      candidate.claim,
      candidate.kind === "incompatible_claim_values" ? candidate.conflictingClaim : candidate.evidence,
    ],
    ref: candidate.ref,
    citations: candidate.citations,
  };
}

function score(expected: Expected[], actual: Prediction[], relevant: (label: Expected["label"]) => boolean) {
  const positives = new Set(expected.filter(({ label }) => relevant(label)).map(pairKey));
  const actualKeys = new Set(actual.map(pairKey));
  if (actualKeys.size !== actual.length) throw new Error("Duplicate conflict prediction");
  const falsePositives = actual.filter((item) => !positives.has(pairKey(item)));
  const falseNegatives = expected.filter((item) => relevant(item.label) && !actualKeys.has(pairKey(item)));
  const counts = {
    tp: positives.size - falseNegatives.length,
    fp: falsePositives.length,
    fn: falseNegatives.length,
    tn: expected.filter((item) => !relevant(item.label) && !actualKeys.has(pairKey(item))).length,
  };
  return { ...counts, falsePositives, falseNegatives };
}

function prepareCase(db: DatabaseSync, item: z.output<typeof caseLabel>) {
  const input = advisoryConflictCorpus[item.id];
  if (!input) throw new Error(`Unknown fixture ${item.id}`);
  const fixture = seedConflictCase(db, item.id, input);
  const records = [...fixture.claims, ...fixture.observations];
  const expected = item.pairs.map(({ pair, class: classification, label, reason }) => ({
    classification,
    label,
    reason,
    pair: pair.map((id) => {
      const record = records.find(({ ref }) => ref.id === id);
      if (!record) throw new Error(`Missing labeled record ${item.id}/${id}`);
      return record.ref;
    }),
  }));
  if (new Set(expected.map(pairKey)).size !== expected.length) throw new Error(`Duplicate pair label in ${item.id}`);
  const detect = createKnowledgeConflictDetector(db);
  const rank = createAdvisoryConflictRanker(db);
  function blocking() {
    return detect(item.id, fixture.paths, fixture.asOf, 100, input.scopes).map(({ conflict, citations, ref }) => {
      if (!conflict) throw new Error("Untyped blocking conflict");
      return {
        classification:
          conflict.kind === "claim_refuted_by_evidence" ? ("claim_evidence" as const) : conflict.classification,
        pair: [
          conflict.claim,
          conflict.kind === "claim_refuted_by_evidence" ? conflict.evidence : conflict.conflictingClaim,
        ],
        ref,
        citations,
      };
    });
  }
  function candidates(minimumScore: number) {
    return rank(item.id, fixture.paths, fixture.asOf, { minimumScore, maxCandidates }, input.scopes);
  }
  return {
    id: item.id,
    expected,
    records,
    sourceRevisions: fixture.sourceRevisions,
    blocking,
    candidates,
  };
}
type PreparedCase = ReturnType<typeof prepareCase>;

function summarizeCases(cases: PreparedCase[], minimumScore: number) {
  return totals(
    cases.map((item) =>
      score(item.expected, item.candidates(minimumScore).map(advisoryPrediction), (label) => label === "review"),
    ),
  );
}

function measure<T>(query: () => T) {
  query(); // warm the prepared query and parser
  const durations: number[] = [];
  let result: T;
  for (let sample = 0; sample < samples; sample++) {
    const start = performance.now();
    result = query();
    durations.push(performance.now() - start);
  }
  return { result: result!, durations };
}

function latency(durations: number[]) {
  const sorted = [...durations].sort((a, b) => a - b);
  return {
    samples: sorted.length,
    p50Ms: sorted[Math.ceil(sorted.length * 0.5) - 1],
    p95Ms: sorted[Math.ceil(sorted.length * 0.95) - 1],
  };
}

// Ordinal score quality is measured as the observed fraction of labeled
// review-worthy predictions in each score band, with a Wilson 95% interval.
function calibration(cases: ReturnType<typeof evaluateCase>[]) {
  const bands = new Map<number, { count: number; relevant: number }>();
  for (const item of cases) {
    const labeled = new Set(item.expected.filter(({ label }) => label === "review").map(pairKey));
    for (const candidate of item.unfiltered) {
      const band = bands.get(candidate.rankScore) ?? { count: 0, relevant: 0 };
      band.count++;
      if (labeled.has(pairKey(advisoryPrediction(candidate)))) band.relevant++;
      bands.set(candidate.rankScore, band);
    }
  }
  return [...bands.entries()]
    .sort(([a], [b]) => b - a)
    .map(([rankScore, band]) => {
      const fraction = band.relevant / band.count;
      const z = 1.96;
      const denominator = 1 + z ** 2 / band.count;
      const center = (fraction + z ** 2 / (2 * band.count)) / denominator;
      const radius =
        (z * Math.sqrt((fraction * (1 - fraction)) / band.count + z ** 2 / (4 * band.count ** 2))) / denominator;
      return {
        rankScore,
        ...band,
        observedRelevance: fraction,
        wilson95: [Math.max(0, center - radius), Math.min(1, center + radius)],
      };
    });
}

function evaluateCase(item: PreparedCase, minimumScore: number) {
  const baseline = measure(item.blocking);
  const selected = measure(() => item.candidates(minimumScore));
  const unfiltered = item.candidates(0);
  const relevant = (label: Expected["label"]) => label !== "none";
  const advisory = selected.result.map(advisoryPrediction);
  const reviewKeys = new Set(item.expected.filter(({ label }) => label === "review").map(pairKey));
  let retrieved = 0;
  const averagePrecision = reviewKeys.size
    ? unfiltered.reduce((sum, candidate, index) => {
        if (!reviewKeys.has(pairKey(advisoryPrediction(candidate)))) return sum;
        retrieved++;
        return sum + retrieved / (index + 1);
      }, 0) / reviewKeys.size
    : null;
  const blockingStable = hashJson(baseline.result) === hashJson(item.blocking());
  return {
    id: item.id,
    expected: item.expected,
    inputs: item.records,
    sources: item.sourceRevisions,
    baseline: baseline.result,
    ranked: selected.result,
    unfiltered,
    baselineReview: score(item.expected, baseline.result, relevant),
    combinedReview: score(item.expected, [...baseline.result, ...advisory], relevant),
    blocking: score(item.expected, baseline.result, (label) => label === "blocking"),
    advisory: score(item.expected, advisory, (label) => label === "review"),
    blockingStable,
    averagePrecision,
    baselineDurations: baseline.durations,
    advisoryDurations: selected.durations,
  };
}

function evaluateSplit(cases: PreparedCase[], minimumScore: number) {
  const results = cases.map((item) => evaluateCase(item, minimumScore));
  const ap = results.flatMap(({ averagePrecision }) => (averagePrecision === null ? [] : [averagePrecision]));
  const baselineDurations = results.flatMap(({ baselineDurations }) => baselineDurations);
  const advisoryDurations = results.flatMap(({ advisoryDurations }) => advisoryDurations);
  const combinedDurations = results.flatMap(({ baselineDurations, advisoryDurations }) =>
    baselineDurations.map((duration, index) => duration + advisoryDurations[index]),
  );
  const falsePositiveReasons = new Map<string, number>();
  const falseNegativeReasons = new Map<string, number>();
  function increment(counts: Map<string, number>, reason: string) {
    counts.set(reason, (counts.get(reason) ?? 0) + 1);
  }
  for (const result of results) {
    for (const finding of result.combinedReview.falsePositives) {
      const label = result.expected.find((item) => pairKey(item) === pairKey(finding));
      increment(falsePositiveReasons, label?.reason ?? "unexpected pair or classification");
    }
    for (const label of result.combinedReview.falseNegatives) {
      const ranked = result.unfiltered.find((candidate) => pairKey(advisoryPrediction(candidate)) === pairKey(label));
      increment(
        falseNegativeReasons,
        ranked && ranked.rankScore < minimumScore ? "below selected threshold" : "missing prediction",
      );
    }
  }
  const classificationSlices = Object.fromEntries(
    category.options.map((classification) => {
      const scores = results.map((result) => {
        const expected = result.expected.filter((item) => item.classification === classification);
        const baseline = result.baseline.filter((item) => item.classification === classification);
        const advisory = result.ranked.map(advisoryPrediction).filter((item) => item.classification === classification);
        const relevant = (label: Expected["label"]) => label !== "none";
        return {
          baseline: score(expected, baseline, relevant),
          combined: score(expected, [...baseline, ...advisory], relevant),
        };
      });
      return [
        classification,
        {
          baseline: totals(scores.map(({ baseline }) => baseline)),
          combined: totals(scores.map(({ combined }) => combined)),
        },
      ];
    }),
  );
  return {
    cases: results.length,
    baselineReview: totals(results.map(({ baselineReview }) => baselineReview)),
    combinedReview: totals(results.map(({ combinedReview }) => combinedReview)),
    blocking: totals(results.map(({ blocking }) => blocking)),
    advisory: totals(results.map(({ advisory }) => advisory)),
    blockingStable: results.every(({ blockingStable }) => blockingStable),
    addedReviewerCandidates: results.reduce((sum, { ranked }) => sum + ranked.length, 0),
    meanAveragePrecision: ap.length ? ap.reduce((sum, value) => sum + value, 0) / ap.length : null,
    scoreBands: calibration(results),
    classificationSlices,
    falsePositiveReasons: Object.fromEntries(falsePositiveReasons),
    falseNegativeReasons: Object.fromEntries(falseNegativeReasons),
    latency: {
      baseline: latency(baselineDurations),
      ranking: latency(advisoryDurations),
      combined: latency(combinedDurations),
    },
    externalModelRequests: 0,
    results: results.map(({ baselineDurations: _a, advisoryDurations: _b, ...result }) => result),
  };
}

export function benchmarkAdvisoryConflicts(datasetJson: string) {
  const dataset = datasetSchema.parse(JSON.parse(datasetJson));
  if (
    new Set(dataset.cases.map(({ id }) => id)).size !== dataset.cases.length ||
    dataset.cases.length !== Object.keys(advisoryConflictCorpus).length
  )
    throw new Error("Every advisory fixture requires exactly one golden case label");
  const devLabels = dataset.cases.filter(({ split }) => split === "development");
  const holdoutLabels = dataset.cases.filter(({ split }) => split === "evaluation");
  if (!devLabels.length || !holdoutLabels.length)
    throw new Error("Both development and evaluation labels are required");
  const db = createConflictFixtureDatabase();
  try {
    // Load and tune only development fixtures before opening the evaluation split.
    const development = devLabels.map((item) => prepareCase(db, item));
    const sweep = thresholds.map((minimumScore) => {
      const metrics = summarizeCases(development, minimumScore);
      const denominator = 2 * metrics.tp + metrics.fp + metrics.fn;
      return {
        minimumScore,
        ...metrics,
        f1: denominator ? (2 * metrics.tp) / denominator : 0,
      };
    });
    const selected = [...sweep].sort(
      (a, b) => b.f1 - a.f1 || (b.precision ?? 0) - (a.precision ?? 0) || b.minimumScore - a.minimumScore,
    )[0];
    const developmentReport = evaluateSplit(development, selected.minimumScore);
    const evaluation = holdoutLabels.map((item) => prepareCase(db, item));
    const evaluationReport = evaluateSplit(evaluation, selected.minimumScore);
    const ruleHash = hashJson(
      ["knowledge-conflicts.ts", "knowledge-visibility.ts"].map((file) =>
        readFileSync(new URL(`../persistence/${file}`, import.meta.url), "utf8"),
      ),
    );
    return {
      version: dataset.version,
      datasetHash: createHash("sha256").update(datasetJson).digest("hex"),
      corpusHash: hashJson(advisoryConflictCorpus),
      ruleHash,
      blockingRule: conflictRuleVersion,
      advisoryRule: advisoryConflictRuleVersion,
      selection: {
        developmentHash: hashJson({
          labels: devLabels,
          corpus: devLabels.map(({ id }) => advisoryConflictCorpus[id]),
          ruleHash,
        }),
        method: "maximum development F1, then precision, then higher threshold",
        maxCandidates,
        sweep,
        minimumScore: selected.minimumScore,
      },
      development: developmentReport,
      evaluation: evaluationReport,
    };
  } finally {
    db.close();
  }
}
