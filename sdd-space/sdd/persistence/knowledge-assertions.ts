import type { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import { hashJson } from "../application/content-hash.ts";
import { assertionProblem, knowledgeRelationship, relationshipProblem } from "../application/knowledge-rules.ts";
import { claim, id, revisionRef } from "../contracts/v0.ts";
import {
  confirmDecisionLink,
  confirmKnowledgeClaim,
  proposeKnowledgeClaim,
  proposeKnowledgeLink,
  resolveKnowledgeProposal,
} from "../contracts/knowledge.ts";
import { createKnowledgeProvenanceStore } from "./knowledge-provenance.ts";
import { createKnowledgeEntityStore } from "./knowledge-entities.ts";
import { createLocalProjectAuthority } from "./local-project-authority.ts";
import { createMachineCredentials, machinePrincipal } from "./machine-credentials.ts";
import { writeTransaction } from "./transaction.ts";
import { createDecisionChangeWriter } from "./decision-changes.ts";

const claimInput = claim.omit({ ref: true, supersedes: true });
const linkInput = knowledgeRelationship.omit({ ref: true, supersedes: true });
const principal = z.union([z.strictObject({ id, kind: z.literal("human") }), machinePrincipal]);
type Principal = z.input<typeof principal>;
type Claim = z.infer<typeof claim>;
type Link = z.infer<typeof knowledgeRelationship>;
type Ref = z.infer<typeof revisionRef>;

export function createKnowledgeAssertionStore(db: DatabaseSync) {
  const entities = createKnowledgeEntityStore(db);
  const provenance = createKnowledgeProvenanceStore(db);
  const authority = createLocalProjectAuthority(db);
  const credentials = createMachineCredentials(db);
  let recordDecisionChange: ReturnType<typeof createDecisionChangeWriter> | undefined;
  const activeActor = db.prepare("SELECT kind FROM sdd_local_actors WHERE id = ? AND disabled_at IS NULL");
  const latest = db.prepare(`
    SELECT kind, document FROM sdd_knowledge_assertions
    WHERE project_id = ? AND assertion_id = ? ORDER BY revision DESC LIMIT 1
  `);
  const pinned = db.prepare(`
    SELECT kind, document FROM sdd_knowledge_assertions
    WHERE project_id = ? AND assertion_id = ? AND revision = ? AND content_hash = ?
  `);
  const outgoing = db.prepare(`
    SELECT object_id FROM sdd_knowledge_assertions a
    WHERE project_id = ? AND subject_id = ? AND predicate = ? AND lifecycle = 'active'
      AND assertion_id <> ? AND revision = (
        SELECT MAX(revision) FROM sdd_knowledge_assertions b
        WHERE b.project_id = a.project_id AND b.assertion_id = a.assertion_id
      )
    ORDER BY object_id
  `);
  const insert = db.prepare(`
    INSERT INTO sdd_knowledge_assertions
      (project_id, assertion_id, revision, content_hash, kind, subject_id, subject_revision,
       subject_hash, predicate, object_id, object_revision, object_hash,
       lifecycle, actor_id, created_at, document)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const citation = db.prepare(`
    INSERT INTO sdd_knowledge_citations
      (project_id, assertion_id, assertion_revision, ordinal, source_id,
       source_revision, source_hash, locator)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `);

  function parseRow(row: { kind: unknown; document: unknown }) {
    const document = JSON.parse(String(row.document));
    return row.kind === "claim" ? claim.parse(document) : knowledgeRelationship.parse(document);
  }

  function save(
    projectId: string,
    actor: Principal,
    assertionId: string,
    fields: z.output<typeof claimInput> | z.output<typeof linkInput>,
    expected?: Ref,
  ): Claim | Link {
    const project = id.parse(projectId);
    const key = id.parse(assertionId);
    const who = principal.parse(actor);
    if (activeActor.get(who.id)?.kind !== who.kind) {
      throw new Error("Knowledge writes require an active verified actor");
    }
    const canConfirm = who.kind === "human" && !!authority.authorize(who.id, project, "knowledge.confirm");
    if (who.kind === "human" && !canConfirm && !authority.authorize(who.id, project, "proposal.prepare")) {
      throw new Error("Actor lacks permission to write knowledge in this project");
    }

    if (who.kind !== "human" && !credentials.canAct(who, project, "proposal.prepare")) {
      throw new Error("Machine credential lacks permission to write knowledge in this project");
    }

    const previous = latest.get(project, key);
    const prior = previous && parseRow({ kind: previous.kind, document: previous.document });
    if (
      (prior &&
        (!expected ||
          expected.id !== key ||
          expected.revision !== prior.ref.revision ||
          expected.contentHash !== prior.ref.contentHash)) ||
      (!prior && expected)
    ) {
      throw new Error("The assertion revision has changed");
    }
    if (prior?.epistemicStatus === "confirmed" && !canConfirm) {
      throw new Error("Revising confirmed knowledge requires an authorized human reviewer");
    }

    const identity = { id: key, revision: (prior?.ref.revision ?? 0) + 1 };
    const body = {
      ...fields,
      ref: identity,
      ...(prior && { supersedes: prior.ref }),
    };
    const ref = { ...identity, contentHash: hashJson(body) };
    const record =
      "predicate" in fields ? knowledgeRelationship.parse({ ...body, ref }) : claim.parse({ ...body, ref });
    const link = "predicate" in record ? record : undefined;
    if (
      prior &&
      (prior.subject.id !== record.subject.id ||
        ("predicate" in prior ? prior.predicate !== link?.predicate || prior.object.id !== link.object.id : !!link))
    ) {
      throw new Error("A revision must retain the assertion's identity and endpoints");
    }
    if ("resolutionRationale" in record && !canConfirm)
      throw new Error("A resolution rationale requires an authorized human reviewer");
    const problem = assertionProblem(record, who, canConfirm);
    if (problem) throw new Error(problem);
    if (who.kind === "agent" && !["inferred", "unverified"].includes(record.epistemicStatus)) {
      throw new Error("Agent knowledge must be inferred or unverified");
    }

    const subject = entities.getRevision(project, record.subject);
    if (!subject) throw new Error("The exact subject revision is unavailable in this project");
    const object = link && entities.getRevision(project, link.object);
    if (link) {
      if (!object) throw new Error("The exact object revision is unavailable in this project");
      const invalid = relationshipProblem(
        project,
        link,
        { projectId: project, entity: subject },
        { projectId: project, entity: object },
        who,
        canConfirm,
        (entityId) => outgoing.all(project, entityId, link.predicate, link.ref.id).map((row) => String(row.object_id)),
      );
      if (invalid) throw new Error(invalid);
    }

    const occurredAt = new Date().toISOString();
    insert.run(
      project,
      ref.id,
      ref.revision,
      ref.contentHash,
      link ? "relationship" : "claim",
      record.subject.id,
      record.subject.revision,
      record.subject.contentHash,
      link?.predicate ?? null,
      link?.object.id ?? null,
      link?.object.revision ?? null,
      link?.object.contentHash ?? null,
      record.lifecycle,
      who.id,
      occurredAt,
      JSON.stringify(record),
    );
    record.provenance.forEach(({ snapshot, locator }, index) =>
      citation.run(project, ref.id, ref.revision, index, snapshot.id, snapshot.revision, snapshot.contentHash, locator),
    );
    if (
      subject.kind === "decision" &&
      prior &&
      "statement" in prior &&
      "statement" in record &&
      prior.epistemicStatus === "confirmed" &&
      prior.lifecycle === "active" &&
      prior.truthDomain === "intent"
    ) {
      recordDecisionChange ??= createDecisionChangeWriter(db);
      recordDecisionChange.recordClaim(project, prior, record, occurredAt);
    }
    if (
      link?.predicate === "constrained_by" &&
      object?.kind === "decision" &&
      (["confirmed", "derived"].includes(link.epistemicStatus) ||
        (prior && ["confirmed", "derived"].includes(prior.epistemicStatus)))
    ) {
      recordDecisionChange ??= createDecisionChangeWriter(db);
      recordDecisionChange.recordLink(project, prior && "predicate" in prior ? prior : undefined, link, occurredAt);
    }
    return record;
  }

  function saveClaimInSnapshot(
    projectId: string,
    actor: Principal,
    assertionId: string,
    input: z.input<typeof claimInput>,
    expected?: Ref,
  ) {
    return claim.parse(save(projectId, actor, assertionId, claimInput.parse(input), expected));
  }

  function saveRelationshipInSnapshot(
    projectId: string,
    actor: Principal,
    assertionId: string,
    input: z.input<typeof linkInput>,
    expected?: Ref,
  ) {
    return knowledgeRelationship.parse(save(projectId, actor, assertionId, linkInput.parse(input), expected));
  }

  return {
    confirmVisibleDecisionLink(project: string, actorId: string, input: z.input<typeof confirmDecisionLink>) {
      const request = confirmDecisionLink.parse(input);
      return writeTransaction(db, () => {
        if (!authority.authorize(actorId, project, "knowledge.confirm"))
          throw new Error("Actor is not authorized to confirm a decision link");
        const key = request.operation === "link" ? request.id : request.reviewed.id;
        const current = latest.get(project, key);
        const prior = current && parseRow({ kind: current.kind, document: current.document });
        if (
          prior &&
          (!("predicate" in prior) ||
            prior.predicate !== "constrained_by" ||
            prior.scope.length ||
            prior.provenance.some(({ snapshot }) => !provenance.isPublicHistory(project, snapshot)))
        )
          throw new Error("The decision link is unavailable for review");

        const subjectRef = request.operation === "link" ? request.subject : prior?.subject;
        const decisionRef = request.operation === "link" ? request.decision : prior?.object;
        const subject = subjectRef && entities.getRevision(project, subjectRef);
        const decision = decisionRef && entities.getRevision(project, decisionRef);
        if (!subject || decision?.kind !== "decision") throw new Error("The decision link endpoints are unavailable");
        const endpoints = [subject, decision];
        const actor = { id: actorId, kind: "human" } as const;
        if (request.operation === "archive") {
          if (
            !prior ||
            prior.lifecycle !== "active" ||
            endpoints.some((entry) => entry.sources?.some((source) => !provenance.isPublicHistory(project, source)))
          )
            throw new Error("The active decision link is unavailable");
          const { ref: _ref, supersedes: _supersedes, ...fields } = prior;
          return saveRelationshipInSnapshot(
            project,
            actor,
            key,
            {
              ...fields,
              lifecycle: "archived",
            },
            request.reviewed,
          );
        }
        if (
          endpoints.some(
            (entry) =>
              hashJson(entities.get(project, entry.ref.id)?.ref ?? null) !== hashJson(entry.ref) ||
              entry.sources?.some((source) => !provenance.isCurrentVisible(project, source)),
          ) ||
          request.provenance.some(({ snapshot }) => !provenance.isCurrentVisible(project, snapshot))
        )
          throw new Error("The current endpoints or provenance are unavailable");
        return saveRelationshipInSnapshot(
          project,
          actor,
          key,
          {
            schemaVersion: 0,
            subject: subject.ref,
            object: decision.ref,
            predicate: "constrained_by",
            truthDomain: "intent",
            epistemicStatus: "confirmed",
            lifecycle: "active",
            freshness: "current",
            origin: "explicit",
            scope: [],
            provenance: request.provenance,
          },
          request.reviewed,
        );
      });
    },
    confirmVisibleClaim(project: string, actorId: string, input: z.input<typeof confirmKnowledgeClaim>) {
      const request = confirmKnowledgeClaim.parse(input);
      return writeTransaction(db, () => {
        const subject = entities.get(project, request.proposal.subject.id);
        const current = latest.get(project, request.id);
        const prior = current && parseRow({ kind: current.kind, document: current.document });
        if (
          !subject ||
          hashJson(subject.ref) !== hashJson(request.proposal.subject) ||
          subject.sources?.some((ref) => !provenance.isCurrentVisible(project, ref)) ||
          request.proposal.provenance.some(({ snapshot }) => !provenance.isCurrentVisible(project, snapshot)) ||
          (prior &&
            ("predicate" in prior ||
              prior.scope.length > 0 ||
              prior.provenance.some(({ snapshot }) => !provenance.isPublicHistory(project, snapshot))))
        )
          throw new Error("The claim subject or source is unavailable for confirmation");
        return saveClaimInSnapshot(
          project,
          { id: actorId, kind: "human" },
          request.id,
          {
            ...request.proposal,
            epistemicStatus: "confirmed",
            lifecycle: "active",
            freshness: "current",
            scope: [],
          },
          request.reviewed,
        );
      });
    },
    saveClaimInSnapshot,
    saveClaim(
      projectId: string,
      actor: Principal,
      assertionId: string,
      input: z.input<typeof claimInput>,
      expected?: Ref,
    ) {
      return writeTransaction(db, () => saveClaimInSnapshot(projectId, actor, assertionId, input, expected));
    },
    saveRelationship(
      projectId: string,
      actor: Principal,
      assertionId: string,
      input: z.input<typeof linkInput>,
      expected?: Ref,
    ) {
      return writeTransaction(db, () => saveRelationshipInSnapshot(projectId, actor, assertionId, input, expected));
    },
    saveRelationshipInSnapshot,
    proposeVisibleClaim(project: string, actor: Principal, input: z.input<typeof proposeKnowledgeClaim>) {
      const request = proposeKnowledgeClaim.parse(input);
      return writeTransaction(db, () => {
        const subject = entities.get(project, request.subject.id);
        if (
          !subject ||
          hashJson(subject.ref) !== hashJson(request.subject) ||
          subject.sources?.some((ref) => !provenance.isCurrentVisible(project, ref)) ||
          request.provenance.some(({ snapshot }) => !provenance.isCurrentVisible(project, snapshot))
        ) {
          throw new Error("The proposal subject or provenance snapshot is unavailable");
        }
        if (request.ticketId !== undefined) {
          const ticket = db.prepare("SELECT id FROM tickets WHERE id = ?").get(request.ticketId);
          if (!ticket) throw new Error(`Referenced workspace ticket not found: SDD-${request.ticketId}`);
          if (request.commitHash !== undefined) {
            const commit = db
              .prepare("SELECT 1 FROM ticket_commits WHERE ticket_id = ? AND commit_hash LIKE ?")
              .get(request.ticketId, `${request.commitHash}%`);
            if (!commit) {
              throw new Error(
                `Referenced commit ${request.commitHash} was not recorded on SDD-${request.ticketId}`,
              );
            }
          }
        }
        const normalizedStatement = request.statement.trim().replace(/\s+/g, " ").toLowerCase();
        const dedupKey = hashJson({
          subject: request.subject.id,
          statement: normalizedStatement,
          comparison: request.comparison?.key ?? "",
          basis: request.comparison?.basis ?? "",
        }).slice(0, 16);
        const assertionId = request.id ?? `proposal-claim-${dedupKey}`;
        const existing = latest.get(project, assertionId);
        if (existing && existing.kind === "claim") {
          const parsed = claim.parse(JSON.parse(String(existing.document)));
          if (
            parsed.lifecycle === "active" &&
            (parsed.epistemicStatus === "inferred" || parsed.epistemicStatus === "confirmed") &&
            parsed.statement.trim().replace(/\s+/g, " ").toLowerCase() === normalizedStatement
          ) {
            return parsed;
          }
        }
        return saveClaimInSnapshot(
          project,
          actor,
          assertionId,
          {
            schemaVersion: 0,
            subject: request.subject,
            statement: request.statement,
            truthDomain: request.truthDomain,
            ...(request.comparison && { comparison: request.comparison }),
            epistemicStatus: "inferred",
            lifecycle: "active",
            freshness: "current",
            scope: [],
            provenance: request.provenance,
          },
          existing ? claim.parse(JSON.parse(String(existing.document))).ref : undefined,
        );
      });
    },
    proposeVisibleLink(project: string, actor: Principal, input: z.input<typeof proposeKnowledgeLink>) {
      const request = proposeKnowledgeLink.parse(input);
      return writeTransaction(db, () => {
        const subject = entities.get(project, request.subject.id);
        const object = entities.get(project, request.object.id);
        if (
          !subject ||
          !object ||
          hashJson(subject.ref) !== hashJson(request.subject) ||
          hashJson(object.ref) !== hashJson(request.object) ||
          subject.sources?.some((ref) => !provenance.isCurrentVisible(project, ref)) ||
          object.sources?.some((ref) => !provenance.isCurrentVisible(project, ref)) ||
          request.provenance.some(({ snapshot }) => !provenance.isCurrentVisible(project, snapshot))
        ) {
          throw new Error("The proposal link endpoints or provenance snapshot are unavailable");
        }
        if (request.ticketId !== undefined) {
          const ticket = db.prepare("SELECT id FROM tickets WHERE id = ?").get(request.ticketId);
          if (!ticket) throw new Error(`Referenced workspace ticket not found: SDD-${request.ticketId}`);
          if (request.commitHash !== undefined) {
            const commit = db
              .prepare("SELECT 1 FROM ticket_commits WHERE ticket_id = ? AND commit_hash LIKE ?")
              .get(request.ticketId, `${request.commitHash}%`);
            if (!commit) {
              throw new Error(
                `Referenced commit ${request.commitHash} was not recorded on SDD-${request.ticketId}`,
              );
            }
          }
        }
        const dedupKey = hashJson({
          subject: request.subject.id,
          predicate: request.predicate,
          object: request.object.id,
        }).slice(0, 16);
        const assertionId = request.id ?? `proposal-link-${dedupKey}`;
        const existing = latest.get(project, assertionId);
        if (existing && existing.kind === "relationship") {
          const parsed = knowledgeRelationship.parse(JSON.parse(String(existing.document)));
          if (
            parsed.lifecycle === "active" &&
            (parsed.epistemicStatus === "inferred" || parsed.epistemicStatus === "confirmed") &&
            parsed.predicate === request.predicate &&
            parsed.object.id === request.object.id
          ) {
            return parsed;
          }
        }
        return saveRelationshipInSnapshot(
          project,
          actor,
          assertionId,
          {
            schemaVersion: 0,
            subject: request.subject,
            object: request.object,
            predicate: request.predicate,
            truthDomain: request.truthDomain,
            epistemicStatus: "inferred",
            lifecycle: "active",
            freshness: "current",
            origin: "ai_inferred",
            scope: [],
            provenance: request.provenance,
          },
          existing ? knowledgeRelationship.parse(JSON.parse(String(existing.document))).ref : undefined,
        );
      });
    },
    listInferredProposals(project: string) {
      const rows = db
        .prepare(
          `SELECT a.kind, a.document
           FROM sdd_knowledge_assertions a
           WHERE a.project_id = ?
             AND a.lifecycle = 'active'
             AND json_extract(a.document, '$.epistemicStatus') = 'inferred'
             AND a.revision = (
               SELECT MAX(other.revision) FROM sdd_knowledge_assertions other
               WHERE other.project_id = a.project_id AND other.assertion_id = a.assertion_id
             )
           ORDER BY a.created_at DESC, a.assertion_id ASC
           LIMIT 200`,
        )
        .all(project) as Array<{ kind: string; document: string }>;
      return {
        proposals: rows.map((row) =>
          row.kind === "claim"
            ? { kind: "claim" as const, claim: claim.parse(JSON.parse(row.document)) }
            : { kind: "relationship" as const, relationship: knowledgeRelationship.parse(JSON.parse(row.document)) },
        ),
      };
    },
    resolveInferredProposal(project: string, actorId: string, input: z.input<typeof resolveKnowledgeProposal>) {
      const request = resolveKnowledgeProposal.parse(input);
      return writeTransaction(db, () => {
        if (!authority.authorize(actorId, project, "knowledge.confirm")) {
          throw new Error("Actor is not authorized to confirm or reject knowledge proposals");
        }
        const current = latest.get(project, request.reviewed.id);
        if (!current) throw new Error("Knowledge proposal not found");
        const actor = { id: actorId, kind: "human" } as const;
        if (current.kind === "claim") {
          const parsed = claim.parse(JSON.parse(String(current.document)));
          if (hashJson(parsed.ref) !== hashJson(request.reviewed)) {
            throw new Error("Knowledge proposal revision is stale");
          }
          const { ref: _ref, supersedes: _supersedes, ...fields } = parsed;
          const updated = saveClaimInSnapshot(
            project,
            actor,
            parsed.ref.id,
            {
              ...fields,
              epistemicStatus: request.decision === "confirm" ? "confirmed" : "rejected",
              lifecycle: request.decision === "confirm" ? "active" : "archived",
              freshness: "current",
            },
            request.reviewed,
          );
          return { kind: "claim" as const, claim: updated };
        }
        const parsed = knowledgeRelationship.parse(JSON.parse(String(current.document)));
        if (hashJson(parsed.ref) !== hashJson(request.reviewed)) {
          throw new Error("Knowledge proposal revision is stale");
        }
        const { ref: _ref, supersedes: _supersedes, ...fields } = parsed;
        const updated = saveRelationshipInSnapshot(
          project,
          actor,
          parsed.ref.id,
          {
            ...fields,
            epistemicStatus: request.decision === "confirm" ? "confirmed" : "rejected",
            lifecycle: request.decision === "confirm" ? "active" : "archived",
            freshness: "current",
            origin: request.decision === "confirm" ? "explicit" : parsed.origin,
          },
          request.reviewed,
        );
        return { kind: "relationship" as const, relationship: updated };
      });
    },
    getCurrent(projectId: string, assertionId: string) {
      const row = latest.get(projectId, assertionId);
      return row && parseRow({ kind: row.kind, document: row.document });
    },
    getRevision(projectId: string, input: z.input<typeof revisionRef>) {
      const ref = revisionRef.parse(input);
      const row = pinned.get(projectId, ref.id, ref.revision, ref.contentHash);
      return row && parseRow({ kind: row.kind, document: row.document });
    },
  };
}
