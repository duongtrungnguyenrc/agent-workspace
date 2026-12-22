import { readFileSync } from "node:fs";
import { benchmarkConflicts } from "./conflict-benchmark.ts";

const [split, extra] = process.argv.slice(2);
if (extra || (split !== "development" && split !== "evaluation")) {
  console.error("Usage: pnpm sdd:benchmark-conflicts <development|evaluation>");
  process.exit(2);
}

const labels = readFileSync(new URL("./conflict-golden.json", import.meta.url), "utf8");
console.log(JSON.stringify(benchmarkConflicts(labels, split), null, 2));
