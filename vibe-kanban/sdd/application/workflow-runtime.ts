import type { z } from "zod";
import { workflow } from "../contracts/v0.ts";
import { runtimeOutputs } from "../contracts/workflow-runtime.ts";
import { compileWorkflowCondition } from "./workflow-conditions.ts";

export type WorkflowDefinition = z.output<typeof workflow>;
export type WorkflowStep = WorkflowDefinition["steps"][number];
export type Outputs = z.output<typeof runtimeOutputs>;
export type Flags = Parameters<ReturnType<typeof compileWorkflowCondition>>[0];

export const initialFlags: Flags = {
  approvalAccepted: false,
  changesRequested: false,
  verificationPassed: false,
  contextReady: false,
  contextConflicted: false,
};

export function workflowStep(
  definition: WorkflowDefinition,
  stepId: string,
): WorkflowStep {
  const step = definition.steps.find(({ id }) => id === stepId);
  if (!step) throw new Error("Pinned workflow step is unavailable");
  return step;
}

export function checkedOutputs(step: WorkflowStep, outputs: Outputs) {
  const allowed = step.outputs ?? [];
  if (
    Object.keys(outputs).length !== allowed.length ||
    allowed.some((key) => !Object.hasOwn(outputs, key))
  ) {
    throw new Error("Outputs must match the pinned workflow step");
  }
  return outputs;
}

export function nextWorkflowStep(step: WorkflowStep, flags: Flags) {
  if (!step.transitions.length) return { terminal: true } as const;
  const next = step.transitions.find(
    ({ condition }) => !condition || compileWorkflowCondition(condition)(flags),
  );
  return next
    ? ({ terminal: false, step: next.to } as const)
    : ({ terminal: false, step: undefined } as const);
}

export function canRetryStep(step: WorkflowStep, attempt: number) {
  // An expired lease is not proof that an external side effect did not happen.
  return (
    step.control?.kind !== "effect" && attempt < (step.retry?.attempts ?? 1)
  );
}
