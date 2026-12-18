import { readFileSync } from "node:fs";
import { benchmarkRetrieval } from "./retrieval-benchmark.ts";
import { compareSemanticRetrieval, exportEmbeddingInput } from "./semantic-comparison.ts";

const [split, embeddingsFile, ...extra] = process.argv.slice(2);
if (extra.length || (split !== "development" && split !== "evaluation")) {
  console.error("Usage: pnpm sdd:benchmark-retrieval <development|evaluation> [--embedding-input|embeddings.json]");
  process.exit(2);
}

const labels = readFileSync(new URL("./golden.json", import.meta.url), "utf8");
const report =
  embeddingsFile === "--embedding-input"
    ? exportEmbeddingInput(labels, split)
    : embeddingsFile
      ? compareSemanticRetrieval(labels, split, readFileSync(embeddingsFile, "utf8"))
      : benchmarkRetrieval(labels, split);
console.log(JSON.stringify(report, null, 2));
