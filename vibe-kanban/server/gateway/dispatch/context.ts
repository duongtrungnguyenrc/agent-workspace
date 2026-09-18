import { redactSensitiveValue } from "../security.ts";

const MAX_CONTEXT_BYTES = 60 * 1024;

export function createDispatchContext(deps: Record<string, any>, db: any) {
  function ticket(id: number) {
    return deps.ticketWithGuidance(db, id);
  }

  function assertEligible(value: any) {
    if (value.type !== "task")
      throw new Error("only task tickets can be dispatched");
    if (!value.user_reviewed || !value.approved_revision_id)
      throw new Error("ticket execution plan is not approved");
    const currentPlan = [...value.revisions]
      .reverse()
      .find((revision: any) => revision.kind === "execution_plan");
    if (!currentPlan || currentPlan.id !== value.approved_revision_id)
      throw new Error("ticket approval is stale");
    if (!value.execution_plan?.trim())
      throw new Error("ticket has no execution plan");
    if (!["open", "in_progress"].includes(value.status))
      throw new Error(`ticket status ${value.status} cannot be dispatched`);
    if (!value.workflow?.stage || value.workflow.stage.gate === "approval")
      throw new Error("ticket workflow is not ready for implementation");
    return value;
  }

  function hierarchy(value: any) {
    const items = [];
    let current = value;
    while (current?.parent_id) {
      current = ticket(current.parent_id);
      items.unshift({
        id: current.id,
        type: current.type,
        title: current.title,
        specification: current.specification,
      });
    }
    return items;
  }

  function build(id: number, skillNames: string[] = []) {
    const value = assertEligible(ticket(id));
    const instructions = deps
      .listInstructions()
      .instructions.map((item: any) => ({
        name: item.name,
        path: item.path,
        content: item.content,
      }));
    const workflow = deps.loadWorkflow(
      value.workflow_name || "task-implementation",
    );
    const skills = [...new Set(skillNames)].map((name) => {
      const skill = deps.getSkill(name);
      return {
        name: skill.name,
        description: skill.description,
        workflow: skill.workflow,
        documents: skill.documents,
      };
    });
    const context = redactSensitiveValue({
      ticket: {
        id: value.id,
        title: value.title,
        status: value.status,
        specification: value.specification,
        executionPlan: value.execution_plan,
        planSteps: value.plan_steps,
        source: {
          type: value.source_type,
          id: value.source_id,
          url: value.source_url,
          snapshot: value.source_snapshot,
          evidence: value.source_evidence,
        },
        openQuestions: value.open_questions,
        localReview: value.local_review,
      },
      hierarchy: hierarchy(value),
      instructions,
      workflow,
      skills,
    });
    const serialized = JSON.stringify(context);
    if (Buffer.byteLength(serialized) > MAX_CONTEXT_BYTES)
      throw new Error(
        "dispatch context exceeds 60 KiB; select fewer skills or reduce source context",
      );
    return context as any;
  }

  return { ticket, assertEligible, build };
}

export function renderDispatchPrompt(
  context: any,
  request: string,
  role = "primary",
  specialistKey?: string,
) {
  const roleInstruction =
    role === "specialist"
      ? `Act as the ${specialistKey || "specialist"} specialist. Produce an attributable analysis for the primary agent.`
      : role === "aggregation"
        ? "Aggregate the specialist results into one implementation-ready conclusion. Resolve conflicts explicitly."
        : "Implement the approved ticket plan without bypassing local review, commit, push, PR, or merge gates.";
  return `${roleInstruction}\n\nExecution context:\n${JSON.stringify(context, null, 2)}\n\nUser request:\n${request || "Execute the approved plan."}`;
}
