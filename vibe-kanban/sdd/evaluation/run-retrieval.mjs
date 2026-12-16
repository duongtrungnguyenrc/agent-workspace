import { readFileSync } from "node:fs";
import { benchmarkRetrieval } from "./retrieval-benchmark.ts";

const [split, extra] = process.argv.slice(2);
if (extra || (split !== "development" && split !== "evaluation")) {
  console.error("Usage: pnpm sdd:benchmark-retrieval <development|evaluation>");
  process.exit(2);
}

const labels = readFileSync(new URL("./golden.json", import.meta.url), "utf8");
console.log(JSON.stringify(benchmarkRetrieval(labels, split), null, 2));
