import { readFileSync } from "node:fs";
import { benchmarkAdvisoryConflicts } from "./advisory-conflict-benchmark.ts";

if (process.argv.length !== 2) {
  console.error("Usage: pnpm sdd:benchmark-advisory-conflicts");
  process.exit(2);
}

const labels = readFileSync(new URL("./advisory-conflict-golden.json", import.meta.url), "utf8");
console.log(JSON.stringify(benchmarkAdvisoryConflicts(labels), null, 2));
