import { z } from "zod";
import { workflow } from "../contracts/v0.ts";
import { hashJson } from "./content-hash.ts";
import { compileWorkflowCondition } from "./workflow-conditions.ts";

export type ConfigDiagnostic = {
  file: string;
  path: Array<string | number>;
  message: string;
  line?: number;
  column?: number;
};

export function schemaDiagnostics(
  file: string,
  error: z.ZodError,
): ConfigDiagnostic[] {
  return error.issues.map(({ path, code, message }) => ({
    file,
    path: path.map((part) => (typeof part === "symbol" ? String(part) : part)),
    message:
      code === "unrecognized_keys"
        ? "Unsupported configuration field"
        : message,
  }));
}

type Definition = z.output<typeof workflow>;
type Step = Definition["steps"][number];

function reachable(steps: Map<string, Step>, start: string, blocked?: string) {
  const visited = new Set<string>();
  const queue = [start];
  for (const id of queue) {
    if (visited.has(id) || id === blocked) continue;
    visited.add(id);
    for (const exit of steps.get(id)?.transitions ?? []) queue.push(exit.to);
  }
  return visited;
}

export function compileWorkflow(file: string, input: unknown) {
  const result = workflow.safeParse(input);
  if (!result.success)
    return { diagnostics: schemaDiagnostics(file, result.error) };

  const definition = result.data;
  const steps = new Map(definition.steps.map((step) => [step.id, step]));
  const seen = reachable(steps, definition.start);
  const diagnostics: ConfigDiagnostic[] = [];
  const report = (path: ConfigDiagnostic["path"], message: string) =>
    diagnostics.push({ file, path, message });

  definition.steps.forEach((step, index) => {
    const path = ["steps", index];
    if (!seen.has(step.id))
      report([...path, "id"], "Unreachable workflow step");
    if (
      ![...reachable(steps, step.id)].some(
        (id) => !steps.get(id)?.transitions.length,
      )
    ) {
      report([...path, "transitions"], "Step needs a path to a terminal state");
    }
    if (step.outputs && new Set(step.outputs).size !== step.outputs.length) {
      report([...path, "outputs"], "Duplicate workflow output");
    }
    if (step.terminal && (step.transitions.length || step.control)) {
      report(
        [...path, "terminal"],
        "Terminal steps cannot have transitions or execution controls",
      );
    }
    const conditions = new Set<string | undefined>();
    step.transitions.forEach((transition, edgeIndex) => {
      const edge = [...path, "transitions", edgeIndex];
      if (conditions.has(transition.condition))
        report(edge, "Duplicate transition condition");
      conditions.add(transition.condition);
      if (transition.condition === undefined) {
        if (edgeIndex !== step.transitions.length - 1)
          report(edge, "Unconditional fallback must be last");
        return;
      }
      try {
        compileWorkflowCondition(transition.condition);
      } catch {
        report(
          [...edge, "condition"],
          "Invalid or unsupported boolean CEL expression",
        );
      }
    });

    for (const [inputIndex, dependency] of (step.consumes ?? []).entries()) {
      const producer = steps.get(dependency.step);
      if (
        dependency.step === step.id ||
        !producer?.outputs?.includes(dependency.output)
      ) {
        report(
          [...path, "consumes", inputIndex],
          "Unknown output of a preceding step",
        );
      } else if (
        reachable(steps, definition.start, dependency.step).has(step.id)
      ) {
        report(
          [...path, "consumes", inputIndex],
          "The output must be available on every path to this step",
        );
      }
    }

    if (step.control?.kind === "effect") {
      const gateId = step.control.requiresApproval;
      const gate = steps.get(gateId);
      const accepted = gate?.transitions.some(
        (exit) => exit.condition === "approvalAccepted",
      );
      const bypass =
        reachable(steps, definition.start, gateId).has(step.id) ||
        gate?.transitions.some(
          (exit) =>
            exit.condition !== "approvalAccepted" &&
            reachable(steps, exit.to, gateId).has(step.id),
        );
      if (!accepted || gate?.control?.kind !== "human_review" || bypass) {
        report(
          [...path, "control", "requiresApproval"],
          "Effect needs a human approval on every path",
        );
      }
    }
  });

  if (diagnostics.length) return { diagnostics };
  return {
    diagnostics,
    compiled: {
      definition,
      ref: {
        id: definition.id,
        revision: definition.revision,
        contentHash: hashJson(definition),
      },
    },
  };
}
