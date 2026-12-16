type ApprovalView = {
  type: string;
  executionPlan: string;
  planStepCount: number;
};

export function legacyApprovalValidation(
  ticket: ApprovalView,
): string | undefined {
  if (ticket.type !== "task") {
    return "only task tickets can be approved for implementation";
  }
  if (!ticket.executionPlan.trim()) {
    return "cannot approve ticket without an execution plan";
  }
  if (!ticket.planStepCount) {
    return "execution plan must contain at least one Markdown checklist step (- [ ])";
  }
}
