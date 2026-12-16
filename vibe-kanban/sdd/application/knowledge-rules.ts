import { z } from "zod";
import type { claim } from "../contracts/v0.ts";
import type {
  entityKind,
  knowledgeEntity,
  knowledgeRelationship,
} from "../contracts/knowledge.ts";
import { actorKind } from "./project-authority.ts";

export {
  entityKind,
  knowledgeEntity,
  knowledgePredicate,
  knowledgeRelationship,
} from "../contracts/knowledge.ts";

type Entity = z.infer<typeof knowledgeEntity>;
type Kind = z.infer<typeof entityKind>;
type Relationship = z.infer<typeof knowledgeRelationship>;
type Assertion = z.infer<typeof claim> | Relationship;
type Principal = { kind: z.infer<typeof actorKind> };

const implementationKinds = new Set<Kind>([
  "repository",
  "module",
  "component",
  "api",
]);
const intentKinds = new Set<Kind>([
  "requirement",
  "decision",
  "invariant",
  "specification",
]);
const sourceKinds = new Set<Kind>(["source_artifact", "source_ticket"]);
const workKinds = new Set<Kind>([
  "work_item",
  "agent_ticket",
  "executable_ticket",
]);
const dependencyKinds = new Set<Kind>([
  ...implementationKinds,
  ...workKinds,
  "dependency",
]);

const validEndpoints: Record<
  Relationship["predicate"],
  (subject: Kind, object: Kind) => boolean
> = {
  derived_from: (_subject, object) => sourceKinds.has(object),
  relates_to: () => true,
  implements: (subject, object) =>
    implementationKinds.has(subject) && intentKinds.has(object),
  depends_on: (subject, object) =>
    dependencyKinds.has(subject) && dependencyKinds.has(object),
  constrained_by: (_subject, object) =>
    object === "invariant" || object === "decision",
  supersedes: (subject, object) =>
    subject === object && intentKinds.has(subject),
  touches: (subject, object) =>
    workKinds.has(subject) && implementationKinds.has(object),
  child_of: (subject, object) =>
    subject === "work_item" && object === "work_item",
};

export function assertionProblem(
  assertion: Assertion,
  principal: Principal,
  canConfirmKnowledge: boolean,
) {
  if (
    assertion.epistemicStatus === "confirmed" &&
    (principal.kind !== "human" || !canConfirmKnowledge)
  ) {
    return "Confirmed knowledge requires an authorized human decision";
  }
  if (
    assertion.validFrom &&
    assertion.validUntil &&
    Date.parse(assertion.validFrom) >= Date.parse(assertion.validUntil)
  ) {
    return "Validity must end after it begins";
  }
}

function sameRevision(first: Entity["ref"], second: Entity["ref"]) {
  return (
    first.id === second.id &&
    first.revision === second.revision &&
    first.contentHash === second.contentHash
  );
}

type Endpoint = { projectId: string; entity: Entity };

export function relationshipProblem(
  projectId: string,
  link: Relationship,
  subject: Endpoint,
  object: Endpoint,
  principal: Principal,
  canConfirmKnowledge: boolean,
  outgoing: (entityId: string) => readonly string[],
) {
  const assertionError = assertionProblem(link, principal, canConfirmKnowledge);
  if (assertionError) return assertionError;
  if (subject.projectId !== projectId || object.projectId !== projectId) {
    return "Relationship endpoints must belong to the same project";
  }
  if (
    !sameRevision(link.subject, subject.entity.ref) ||
    !sameRevision(link.object, object.entity.ref)
  ) {
    return "Relationship endpoints do not match the pinned entity revisions";
  }
  if (link.subject.id === link.object.id)
    return "A relationship requires distinct entities";
  if (
    !validEndpoints[link.predicate](subject.entity.kind, object.entity.kind)
  ) {
    return "Relationship predicate does not support these endpoint types";
  }

  // The repository supplies active, project-local edges of the same predicate.
  if (
    link.predicate === "depends_on" ||
    link.predicate === "supersedes" ||
    link.predicate === "child_of"
  ) {
    const seen = new Set<string>();
    const queue = [link.object.id];
    for (let index = 0; index < queue.length; index += 1) {
      const next = queue[index];
      if (next === link.subject.id)
        return "Relationship would introduce a cycle";
      if (seen.has(next)) continue;
      seen.add(next);
      for (const neighbor of outgoing(next)) queue.push(neighbor);
    }
  }
}
