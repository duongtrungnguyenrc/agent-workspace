import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import type { z } from "zod";
import {
  agentTicketHash,
  approveAgentTicket,
  type AgentTicketReview,
} from "../../../sdd/application/approve-agent-ticket.ts";
import type { agentTicket } from "../../../sdd/contracts/v0.ts";
import { createAgentTicketReviewStore } from "../../../sdd/persistence/agent-ticket-reviews.ts";
import { applySddMigrations } from "../../../sdd/persistence/migrations.ts";
import { createLocalProjectAuthority } from "../../../sdd/persistence/local-project-authority.ts";
import { SourceConnectorError } from "../../../sdd/application/source-connector.ts";
import { createSourceImports } from "../../../sdd/persistence/source-imports.ts";
import { writeTransaction } from "../../../sdd/persistence/transaction.ts";

const human = { id: "reviewer-1", kind: "human" } as const;
const projectId = "project-1";

test("a Jira restriction blocks approval of a draft with an exact archived citation", (t) => {
  const { db, store, authority } = fixture();
  t.after(() => db.close());
  const sources = createSourceImports(db);
  const item = {
    provider: "jira-tenant",
    externalKey: "PROJECT-6",
    origin: "issue_tracker" as const,
    title: "Imported requirement",
    text: "Verify reconciliation",
    locator: "https://example.invalid/browse/PROJECT-6",
    upstreamRevision: "2026-12-14T00:00:00Z",
    permissionScope: [],
  };
  const { snapshot } = sources.ingest(projectId, item);
  const review = draft(2);
  review.artifact.citations = [{ snapshot: snapshot.ref, locator: "summary" }];
  review.artifact.ref.contentHash = agentTicketHash(review.artifact);
  store.stageReview(review);
  const refresh = sources.beginRefresh(projectId, item.provider, item.externalKey);
  sources.failRefresh(refresh, new SourceConnectorError("restricted"));
  const command = { decision: "approve", reviewed: review.artifact.ref };
  const result = approveAgentTicket(store, authority, human, command);
  assert.equal(result.ok ? null : result.error.code, "conflict");
  assert.equal(
    store.transaction((tx) => tx.approvedRevision(command.reviewed)),
    undefined,
  );
});

function ref(id: string, revision = 1) {
  return { id, revision, contentHash: "a".repeat(64) };
}

function draft(revision = 1): AgentTicketReview {
  const artifact: z.infer<typeof agentTicket> = {
    schemaVersion: 0,
    kind: "agent_ticket",
    ref: ref("agent-ticket-1", revision),
    workItem: ref("work-item-1"),
    solution: "Validate all imported workflow definitions before activation",
    citations: [],
    repositoryObservations: [],
    graphReferences: [],
    assumptions: [],
    conflicts: [],
    risks: [],
    acceptanceCriteria: ["Invalid workflows produce a diagnostic"],
    verificationPlan: ["Run the workflow contract tests"],
    executionPlan: ["Call the validator before activation"],
  };
  artifact.ref.contentHash = agentTicketHash(artifact);
  return {
    projectId,
    state: "needs_review",
    artifact,
    pins: { policy: ref("policy-1"), configuration: ref("config-1") },
  };
}

function fixture() {
  const db = new DatabaseSync(":memory:");
  writeTransaction(db, () => applySddMigrations(db));
  const store = createAgentTicketReviewStore(db);
  const review = draft();
  const identity = createLocalProjectAuthority(db);
  identity.putProject({ id: review.projectId, ...review.pins });
  identity.createActor(human);
  identity.grantRole(human.id, review.projectId, "approver");
  const authority = identity.approvalAuthority;
  store.stageReview(review);
  const command = { decision: "approve", reviewed: review.artifact.ref };

  return { db, store, review, identity, authority, command };
}

test("requires an explicit approval and a human principal with project permission", (t) => {
  const { db, store, authority, command } = fixture();
  t.after(() => db.close());
  const cases = [
    [human, { reviewed: command.reviewed }, "invalid_input"],
    [human, { ...command, approverId: human.id }, "invalid_input"],
    [{ ...human, kind: "agent" }, command, "forbidden"],
    [{ ...human, kind: "service" }, command, "forbidden"],
    [{ ...human, id: "different-reviewer" }, command, "not_found"],
  ] as const;
  for (const [actor, input, expected] of cases) {
    const result = approveAgentTicket(store, authority, actor, input);
    assert.equal(result.ok ? null : result.error.code, expected);
  }
  assert.equal(
    store.transaction((tx) => tx.approvedRevision(command.reviewed)),
    undefined,
  );
});

test("persists one immutable approval with the exact reviewed and policy revisions", (t) => {
  const { db, store, review, authority, command } = fixture();
  t.after(() => db.close());
  const result = approveAgentTicket(store, authority, human, command);
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.ticket.approverId, human.id);
  assert.deepEqual(result.ticket.approvedAgentTicket, command.reviewed);
  assert.deepEqual(result.ticket.policy, review.pins.policy);
  assert.deepEqual(result.ticket.configuration, review.pins.configuration);
  assert.match(result.ticket.ref.contentHash, /^[a-f0-9]{64}$/);
  assert.deepEqual(approveAgentTicket(store, authority, human, command), result);

  const next = draft(2);
  store.stageReview(next);
  const stale = approveAgentTicket(store, authority, human, command);
  assert.equal(stale.ok ? null : stale.error.code, "conflict");
  assert.deepEqual(
    store.transaction((tx) => tx.approvedRevision(command.reviewed)),
    result.ticket,
  );
  assert.throws(() => store.stageReview(next), /revisions must advance/);
  const refining = { ...draft(3), state: "refining" as const };
  assert.throws(() => store.stageReview({ ...refining, projectId: "other-project" }), /same project/);
  store.stageReview(refining);
  const early = approveAgentTicket(store, authority, human, {
    ...command,
    reviewed: refining.artifact.ref,
  });
  assert.equal(early.ok ? null : early.error.code, "conflict");
});

test("rejects mismatched draft or policy hashes and rolls back interrupted approval", (t) => {
  const { db, store, review, identity, authority, command } = fixture();
  t.after(() => db.close());
  assert.throws(
    () =>
      store.stageReview({
        ...review,
        artifact: { ...review.artifact, solution: "Changed content" },
      }),
    /revision hash/,
  );
  const mismatch = approveAgentTicket(store, authority, human, {
    ...command,
    reviewed: { ...command.reviewed, contentHash: "b".repeat(64) },
  });
  assert.equal(mismatch.ok ? null : mismatch.error.code, "conflict");

  identity.putProject({
    id: review.projectId,
    ...review.pins,
    configuration: ref("config-1", 2),
  });
  const policyConflict = approveAgentTicket(store, authority, human, command);
  assert.equal(policyConflict.ok ? null : policyConflict.error.code, "conflict");
  identity.putProject({ id: review.projectId, ...review.pins });

  db.exec(`
    CREATE TRIGGER interrupt_approval AFTER INSERT ON sdd_executable_tickets
    BEGIN
      SELECT RAISE(FAIL, 'approval interrupted');
    END;
  `);
  assert.throws(() => approveAgentTicket(store, authority, human, command), /approval interrupted/);
  assert.equal(
    store.transaction((tx) => tx.approvedRevision(command.reviewed)),
    undefined,
  );
  db.exec("DROP TRIGGER interrupt_approval");
  assert.equal(approveAgentTicket(store, authority, human, command).ok, true);
});
