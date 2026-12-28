import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { executeTddCycle } from "../sdd/filesystem/tdd-execution.ts";
import { runTicketTdd } from "../sdd/runtime/execution/ticket-tdd.mjs";
import { agentAssignmentEnvironment } from "../sdd/runtime/agent-runtime.mjs";
import { openDb } from "./domain.mjs";

export async function runTddCommand(args) {
  const { values } = parseArgs({ args, options: {
    root: { type: "string" }, input: { type: "string" }, json: { type: "boolean" }, ticket: { type: "string" },
  } });
  if (!values.input) throw new Error("Use --input with a JSON file");
  const input = JSON.parse(readFileSync(values.input, "utf8"));
  const controller = new AbortController();
  const cancel = () => controller.abort();
  process.once("SIGINT", cancel);
  process.once("SIGTERM", cancel);
  try {
    if (values.ticket !== undefined) {
      const binding = agentAssignmentEnvironment(process.env);
      if (!binding || values.ticket !== String(binding.id) || values.root !== undefined) {
        throw new Error("Managed TDD requires the matching review assignment environment and does not accept --root");
      }
      const db = openDb();
      try {
        console.log(JSON.stringify(await runTicketTdd(db, binding.id, binding.token, input, controller.signal), null, 2));
      } finally {
        db.close();
      }
    } else {
      console.log(JSON.stringify(await executeTddCycle(resolve(values.root ?? process.cwd()), input, controller.signal), null, 2));
    }
  } finally {
    process.removeListener("SIGINT", cancel);
    process.removeListener("SIGTERM", cancel);
  }
}
