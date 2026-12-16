import { createHash } from "node:crypto";
import { z } from "zod";

const text = z.string().min(1);
const group = z.enum(["mandatory", "relevant", "historical", "conflict"]);
const candidate = z.strictObject({
  id: text,
  group,
  source: text,
  revision: text,
  freshness: z.enum(["current", "stale", "restricted", "unknown"]),
});
const fact = candidate.extend({
  truth: z.enum(["intent", "implementation", "verification"]),
  path: z.array(text).min(2),
});

const scenario = z.strictObject({
  id: text,
  split: z.enum(["development", "evaluation"]),
  request: text,
  facts: z.array(fact),
  missing: z.array(text),
});

export const datasetSchema = z
  .strictObject({
    version: z.union([z.literal(1), z.literal(2)]),
    cases: z.array(scenario).min(1),
  })
  .superRefine((dataset, ctx) => {
    const scenarios = new Set<string>();
    dataset.cases.forEach((entry, caseIndex) => {
      if (scenarios.has(entry.id)) {
        ctx.addIssue({
          code: "custom",
          path: ["cases", caseIndex, "id"],
          message: "Duplicate scenario ID",
        });
      }
      scenarios.add(entry.id);
      const ids = new Set<string>();
      entry.facts.forEach((item, factIndex) => {
        if (ids.has(item.id) || item.path.at(-1) !== item.id) {
          ctx.addIssue({
            code: "custom",
            path: ["cases", caseIndex, "facts", factIndex],
            message:
              "Fact ID must be unique in the scenario and match the end of its path",
          });
        }
        ids.add(item.id);
      });
    });
  });

const predictionSchema = z.strictObject({
  facts: z.array(candidate),
  missing: z.array(text),
});

function ratio(numerator: number, denominator: number) {
  return denominator === 0 ? null : numerator / denominator;
}

export function evaluateContext(
  datasetJson: string,
  split: z.infer<typeof scenario>["split"],
  predictions: Record<string, unknown>,
) {
  const dataset = datasetSchema.parse(JSON.parse(datasetJson));
  const results = dataset.cases
    .filter((entry) => entry.split === split)
    .map((entry) => {
      const prediction = predictionSchema.parse(
        Object.hasOwn(predictions, entry.id)
          ? predictions[entry.id]
          : { facts: [], missing: [] },
      );
      const actual = new Map(prediction.facts.map((item) => [item.id, item]));
      if (actual.size !== prediction.facts.length) {
        throw new Error(`Duplicate predicted fact in ${entry.id}`);
      }

      const found = entry.facts.filter((expected) => actual.has(expected.id));
      const grouped = found.filter(
        (expected) => actual.get(expected.id)?.group === expected.group,
      );
      const cited = found.filter((expected) => {
        const item = actual.get(expected.id);
        return (
          item?.source === expected.source &&
          item.revision === expected.revision
        );
      });
      const fresh = found.filter(
        (expected) => actual.get(expected.id)?.freshness === expected.freshness,
      );
      const missing = new Set(prediction.missing);
      const count = (
        items: z.infer<typeof candidate>[],
        label: z.infer<typeof group>,
      ) => items.filter((item) => item.group === label).length;

      return {
        id: entry.id,
        mandatoryRecall: ratio(
          count(grouped, "mandatory"),
          count(entry.facts, "mandatory"),
        ),
        precision: ratio(grouped.length, actual.size),
        provenanceCoverage: ratio(cited.length, entry.facts.length),
        citationCorrectness: ratio(cited.length, actual.size),
        freshnessAccuracy: ratio(fresh.length, found.length),
        conflictRecall: ratio(
          count(grouped, "conflict"),
          count(entry.facts, "conflict"),
        ),
        falseBlocking:
          count(prediction.facts, "conflict") - count(grouped, "conflict"),
        missingRecall: ratio(
          entry.missing.filter((item) => missing.has(item)).length,
          entry.missing.length,
        ),
      };
    });

  return {
    version: dataset.version,
    datasetHash: createHash("sha256").update(datasetJson).digest("hex"),
    split,
    results,
  };
}
