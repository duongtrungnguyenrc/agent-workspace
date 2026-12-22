export function reviewImpact(
  current: {
    specification: string;
    execution_plan: string;
    status: string;
    local_review: string;
    user_reviewed: boolean;
  },
  proposed: { specification?: string; execution_plan?: string },
) {
  const specChanged = proposed.specification !== undefined && proposed.specification !== current.specification;
  const planChanged = proposed.execution_plan !== undefined && proposed.execution_plan !== current.execution_plan;
  const invalidatesApproval = specChanged || planChanged;
  return {
    specChanged,
    planChanged,
    invalidatesApproval,
    auditInvalidation: invalidatesApproval && current.user_reviewed,
    resetLocalReview:
      invalidatesApproval && !["closed", "cancelled"].includes(current.status) && current.local_review !== "pending",
  };
}

export function parsePlanSteps(plan: unknown) {
  return String(plan || "")
    .split("\n")
    .map((line) => line.match(/^-\s*\[([ xX])\]\s+(.+?)\s*$/))
    .filter((match) => match !== null)
    .map((match, index) => ({
      position: index + 1,
      title: match[2],
      status: match[1].toLowerCase() === "x" ? "completed" : "pending",
    }));
}

export function lintExecutionPlan(ticket: { specification?: string }, plan: unknown) {
  const warnings = [];
  if (!parsePlanSteps(plan).length) {
    warnings.push(
      "the execution plan has no top-level checklist item (`- [ ]` at column 0), so `approve` will reject it",
    );
  }
  if (!String(ticket.specification || "").trim()) {
    warnings.push(
      "this task has no specification; the plan stage asks you to rewrite the requirement before planning against it",
    );
  }
  return warnings;
}
