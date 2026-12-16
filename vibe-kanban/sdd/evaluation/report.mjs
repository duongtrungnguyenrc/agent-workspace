import { readFileSync } from "node:fs";
import { evaluateContext } from "./score.ts";

const [split, predictionsPath, datasetPath, ...extra] = process.argv.slice(2);
if (
  (split !== "development" && split !== "evaluation") ||
  !predictionsPath ||
  extra.length
) {
  console.error(
    "Usage: pnpm sdd:evaluate <development|evaluation> <predictions.json> [dataset.json]",
  );
  process.exit(2);
}

try {
  const dataset = readFileSync(
    datasetPath ?? new URL("./golden.json", import.meta.url),
    "utf8",
  );
  const predictions = JSON.parse(readFileSync(predictionsPath, "utf8"));
  if (
    predictions === null ||
    typeof predictions !== "object" ||
    Array.isArray(predictions)
  ) {
    throw new Error("Predictions must be a JSON object keyed by scenario ID");
  }
  const report = evaluateContext(dataset, split, predictions);
  console.log(JSON.stringify(report, null, 2));
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 2;
}
