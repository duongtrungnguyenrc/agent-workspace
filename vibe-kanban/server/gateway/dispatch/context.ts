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

  /**
   * What the other workspaces on this ticket are doing, as the agent needs to know it.
   *
   * This is the whole point of co-work being agent-first: two agents on two machines, each with its own
   * providers and its own checkout, and the only thing that stops them doing the same work twice — or each
   * assuming the other did it — is knowing which part is whose and what the other one has already found.
   *
   * Deliberately only what crossed the link. Nothing here is read out of the other workspace, because nothing
   * can be: these are the turns the two sides chose to put in front of each other.
   */
  function coWork(ticketId: number) {
    const links = (deps.listCowork?.(db, { ticketId }) || []).filter(
      (link: any) => link.live,
    );
    if (!links.length) return null;
    const mine = links.find((link: any) => link.direction === "received");
    return {
      /** What this side took on. Null when this side is the one handing parts out. */
      yourPart: mine?.part || null,
      with: links.map((link: any) => ({
        workspace: link.peerName,
        code: link.peerCode,
        theirPart: link.direction === "sent" ? link.part : null,
        status: link.status,
        answering: link.online,
        // Oldest first, and trimmed: an agent needs the shape of what happened, not every word of it.
        said: (deps.listCoworkMessages?.(db, { coworkId: link.id }) || [])
          .slice(-20)
          .map((message: any) => ({
            from: message.origin === "ours" ? "this workspace" : link.peerName,
            kind: message.kind,
            author: message.author,
            text: String(message.body || "").slice(0, 2000),
            at: message.createdAt,
          })),
      })),
    };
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
      coWork: coWork(value.id),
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
  return `${roleInstruction}${coWorkInstruction(context?.coWork)}\n\nExecution context:\n${JSON.stringify(context, null, 2)}\n\nUser request:\n${request || "Execute the approved plan."}`;
}

/**
 * Telling the agent it is not alone on this.
 *
 * Without it, two agents given the same ticket do the same work twice and then disagree about it. The division is
 * in the context either way, but an agent reading a `coWork` key in a JSON blob will not reliably act on it, and
 * this is the one thing about co-work that changes what it should do.
 */
function coWorkInstruction(coWork: any) {
  if (!coWork?.with?.length) return "";
  const others = coWork.with
    .map((entry: any) =>
      entry.theirPart
        ? `${entry.workspace} is taking ${entry.theirPart}`
        : `${entry.workspace} is working this too`,
    )
    .join("; ");
  const mine = coWork.yourPart
    ? ` Your part is ${coWork.yourPart}; leave the rest to them.`
    : "";
  return `\n\nThis ticket is being co-worked on another machine by another agent with its own checkout: ${others}.${mine} Read coWork.with[].said for what they have already established and do not repeat it. You cannot see or change their workspace; anything they need to know has to be said in the shared notes, so state conclusions that affect their part explicitly.`;
}
