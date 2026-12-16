import { randomUUID } from "node:crypto";
import { z } from "zod";
import {
  agentTicket,
  approveAgentTicketInput,
  errorEnvelope,
  executableTicket,
  id,
  revisionRef,
} from "../contracts/v0.ts";
import { hashJson } from "./content-hash.ts";

type RevisionRef = z.infer<typeof revisionRef>;
type ExecutableTicket = z.infer<typeof executableTicket>;
type Artifact = z.infer<typeof agentTicket>;
type PolicyPins = { policy: RevisionRef; configuration: RevisionRef };

// The adapter supplies this principal from its authenticated session. The
// request schema below has no identity or policy fields.
type Actor = { id: string; kind: "human" | "agent" | "service" | "runner" };

export type AgentTicketReview = {
  projectId: string;
  state: "analyzing" | "needs_review" | "refining";
  artifact: Artifact;
  pins: PolicyPins;
};

export interface AgentTicketReviewTransaction {
  currentReview(ticketId: string): AgentTicketReview | undefined;
  sourcesAreCurrent(review: AgentTicketReview): boolean;
  approvedRevision(draft: RevisionRef): ExecutableTicket | undefined;
  saveApproval(projectId: string, ticket: ExecutableTicket): void;
}

export interface AgentTicketApprovalStore {
  transaction<T>(action: (review: AgentTicketReviewTransaction) => T): T;
}

export interface ApprovalAuthority {
  // Resolve permission and current policy pins for this project in the
  // transaction. Only a verified human principal may reach this port.
  resolve(actorId: string, projectId: string): PolicyPins | undefined;
}

export { approveAgentTicketInput };

function sameRevision(first: RevisionRef, second: RevisionRef): boolean {
  return (
    first.id === second.id &&
    first.revision === second.revision &&
    first.contentHash === second.contentHash
  );
}

export function agentTicketHash(artifact: Artifact): string {
  const { ref, ...body } = artifact;
  return hashJson({ ...body, ref: { id: ref.id, revision: ref.revision } });
}

function failure(code: z.infer<typeof errorEnvelope>["code"], message: string) {
  return {
    ok: false as const,
    error: { code, message, correlationId: randomUUID() },
  };
}

export function approveAgentTicket(
  store: AgentTicketApprovalStore,
  authority: ApprovalAuthority,
  actor: Actor,
  input: unknown,
) {
  const request = approveAgentTicketInput.safeParse(input);
  if (!request.success) {
    return failure(
      "invalid_input",
      "An explicit approval of an exact draft revision is required",
    );
  }
  if (actor.kind !== "human" || !id.safeParse(actor.id).success) {
    return failure("forbidden", "Approval requires a verified human reviewer");
  }

  const reviewed = request.data.reviewed;
  return store.transaction((transaction) => {
    const current = transaction.currentReview(reviewed.id);
    const pins = current && authority.resolve(actor.id, current.projectId);
    if (!current || !pins) {
      return failure("not_found", "No review is available for this reviewer");
    }
    const { artifact } = current;
    if (
      !sameRevision(reviewed, artifact.ref) ||
      agentTicketHash(artifact) !== reviewed.contentHash
    ) {
      return failure(
        "conflict",
        "The draft no longer matches the reviewed revision",
      );
    }
    if (
      !sameRevision(pins.policy, current.pins.policy) ||
      !sameRevision(pins.configuration, current.pins.configuration)
    ) {
      return failure(
        "conflict",
        "Policy or configuration changed since review began",
      );
    }
    if (!transaction.sourcesAreCurrent(current)) {
      return failure("conflict", "A draft source is stale or restricted");
    }

    const existing = transaction.approvedRevision(reviewed);
    if (existing) return { ok: true as const, ticket: existing };
    if (current.state !== "needs_review") {
      return failure("conflict", "The draft is not awaiting review");
    }

    const body = {
      schemaVersion: 0 as const,
      kind: "executable_ticket" as const,
      approvedAgentTicket: reviewed,
      approverId: actor.id,
      approvedAt: new Date().toISOString(),
      policy: pins.policy,
      configuration: pins.configuration,
    };
    const identity = { id: randomUUID(), revision: 1 };
    const ticket = executableTicket.parse({
      ...body,
      ref: { ...identity, contentHash: hashJson({ ...body, ref: identity }) },
    });
    transaction.saveApproval(current.projectId, ticket);
    return { ok: true as const, ticket };
  });
}
