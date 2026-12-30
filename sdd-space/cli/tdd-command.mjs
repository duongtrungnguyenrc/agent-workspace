import { consumeOperation } from "../sdd/runtime/automatic-assignment.mjs";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { executeTddCycle } from "../sdd/filesystem/tdd-execution.ts";
import { runTicketTdd } from "../sdd/runtime/execution/ticket-tdd.mjs";
import { agentAssignmentEnvironment } from "../sdd/runtime/agent-runtime.mjs";
import { recordRuntimeLog } from "../sdd/persistence/runtime-logs.ts";
import { openDb } from "./domain.mjs";

export async function runTddCommand(args) {
  const { values } = parseArgs({
    args,
    options: {
      phase: { type: "string" },
      root: { type: "string" },
      input: { type: "string" },
      red: { type: "string" },
      green: { type: "string" },
      json: { type: "boolean" },
      ticket: { type: "string" },
    },
  });
  for (const option of ["--ticket", "--input", "--phase", "--red", "--green"]) {
    if (args.filter((arg) => arg === option || arg.startsWith(option + "=")).length > 1)
      throw new Error("Duplicate " + option);
  }
  if (values.phase !== undefined && (values.phase !== "red" || !values.ticket))
    throw new Error("Use --phase red with --ticket");
  const hasSnapshots = values.red !== undefined || values.green !== undefined;
  if (
    hasSnapshots &&
    (!values.ticket ||
      values.phase ||
      values.root !== undefined ||
      values.input !== undefined ||
      !values.red ||
      !values.green)
  ) {
    throw new Error("Use --red and --green together with --ticket for a full replay");
  }
  let binding = agentAssignmentEnvironment(process.env);
  if (!binding && values.ticket && !values.root && process.env.SDD_AGENT_WORKFLOW === "work") {
    const db = openDb();
    try {
      const token = consumeOperation(db, values.ticket, "run-tdd");
      if (token) binding = { id: Number(values.ticket), token };
    } finally {
      db.close();
    }
  }
  if (values.ticket !== undefined && (!binding || values.ticket !== String(binding.id) || values.root !== undefined))
    throw new Error("Managed TDD requires the matching review assignment environment and does not accept --root");
  if (!values.ticket && binding) throw new Error("Managed TDD requires --ticket");
  if (!hasSnapshots && !values.input && (values.input !== undefined || values.phase !== "red"))
    throw new Error("Use --input with a JSON file");
  const input = hasSnapshots
    ? { red: values.red, green: values.green }
    : values.input === undefined
      ? undefined
      : JSON.parse(readFileSync(values.input, "utf8"));
  const controller = new AbortController();
  const cancel = () => controller.abort();
  process.once("SIGINT", cancel);
  process.once("SIGTERM", cancel);
  try {
    if (values.ticket !== undefined) {
      const db = openDb();
      const start = performance.now();
      const log = {
        source: "cli",
        ticket: binding.id,
        action: "run-tdd",
        event: values.phase === "red" ? "tdd.red" : "tdd.cycle",
      };
      try {
        const output = await runTicketTdd(db, binding.id, binding.token, input, controller.signal, values.phase);
        recordRuntimeLog(db, start, { ...log, outcome: "ok", output });
        console.log(JSON.stringify(output, null, 2));
      } catch (error) {
        recordRuntimeLog(db, start, { ...log, outcome: "error", reason: "tdd-failed" });
        throw error;
      } finally {
        db.close();
      }
    } else {
      console.log(
        JSON.stringify(await executeTddCycle(resolve(values.root ?? process.cwd()), input, controller.signal), null, 2),
      );
    }
  } finally {
    process.removeListener("SIGINT", cancel);
    process.removeListener("SIGTERM", cancel);
  }
}
