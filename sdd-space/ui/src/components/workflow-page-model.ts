import type { WorkflowInput } from "../types/workspace";

export function isDirtyForWorkflow(
  workflowName: string,
  draft: WorkflowInput | null,
  baseline: WorkflowInput | null,
): boolean {
  return Boolean(
    draft &&
    baseline &&
    draft.name === workflowName &&
    baseline.name === workflowName &&
    JSON.stringify(draft) !== JSON.stringify(baseline),
  );
}
