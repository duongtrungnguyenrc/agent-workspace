import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { executeTddCycle } from "../sdd/filesystem/tdd-execution.ts";

export async function runTddCommand(args) {
  const { values } = parseArgs({ args, options: {
    root: { type: "string" }, input: { type: "string" }, json: { type: "boolean" },
  } });
  if (!values.input) throw new Error("Use --input with a JSON file");
  const input = JSON.parse(readFileSync(values.input, "utf8"));
  const controller = new AbortController();
  const cancel = () => controller.abort();
  process.once("SIGINT", cancel);
  process.once("SIGTERM", cancel);
  try {
    console.log(JSON.stringify(await executeTddCycle(resolve(values.root ?? process.cwd()), input, controller.signal), null, 2));
  } finally {
    process.removeListener("SIGINT", cancel);
    process.removeListener("SIGTERM", cancel);
  }
}
