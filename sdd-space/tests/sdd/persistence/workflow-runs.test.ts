import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { fileURLToPath as scriptPath } from "node:url";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { backup, DatabaseSync } from "node:sqlite";
import { test, type TestContext } from "node:test";
import { agentTicketHash, approveAgentTicket } from "../../../sdd/application/approve-agent-ticket.ts";
import { compileProjectConfig } from "../../../sdd/application/project-config.ts";
import { hashJson } from "../../../sdd/application/content-hash.ts";
import { agentTicket, contextBundle, revisionRef } from "../../../sdd/contracts/v0.ts";
import type { ProjectManifest } from "../../../sdd/contracts/project-config.ts";
import { createArtifactBlobs } from "../../../sdd/filesystem/artifact-blobs.ts";
import { createContextDiscovery } from "../../../sdd/persistence/context-discovery.ts";
import { createArtifacts } from "../../../sdd/persistence/artifacts.ts";
import { initProject } from "../../../sdd/filesystem/init-project.ts";
import { provisionLocalSession, readLocalSession } from "../../../sdd/filesystem/local-session.ts";
import { readCleanGitHead } from "../../../sdd/filesystem/git-delivery.ts";
import { observeLocalGit } from "../../../sdd/interfaces/observe-local-git.ts";
import { gitDeliveryObservation } from "../../../sdd/contracts/git-observation.ts";
import { createAgentTicketReviewStore } from "../../../sdd/persistence/agent-ticket-reviews.ts";
import { createKnowledgeEntityStore } from "../../../sdd/persistence/knowledge-entities.ts";
import { createKnowledgeAssertionStore } from "../../../sdd/persistence/knowledge-assertions.ts";
import { createKnowledgeProvenanceStore } from "../../../sdd/persistence/knowledge-provenance.ts";
import { createLocalProjectAuthority } from "../../../sdd/persistence/local-project-authority.ts";
import { createMachineCredentials } from "../../../sdd/persistence/machine-credentials.ts";
import { applySddMigrations } from "../../../sdd/persistence/migrations.ts";
import { createProjectConfigStore } from "../../../sdd/persistence/project-config.ts";
import { createInvariantWaivers } from "../../../sdd/persistence/invariant-waivers.ts";
import { createSourceImports } from "../../../sdd/persistence/source-imports.ts";
import { createSourceChanges } from "../../../sdd/persistence/source-changes.ts";
import { writeTransaction } from "../../../sdd/persistence/transaction.ts";
import { createWorkflowRuns } from "../../../sdd/persistence/workflow-runs.ts";

const projectId = "test-project";
const dev = "developer";
const review = "reviewer";
const admin = "admin";

test("source replacement queues a scoped Change Ticket with immutable context impact", (t) => {
  const f = fixture(t);
  const manifest = {
    ...f.bundle.manifest,
    revision: 2,
    sourceChangeReviewer: review,
  };
  const { bundle } = compileProjectConfig(
    manifest,
    new Map(f.bundle.workflows.map(({ definition }, index) => [manifest.workflows[index].file, definition])),
  );
  assert.ok(bundle);
  const config = createProjectConfigStore(f.db);
  config.stage(admin, bundle);
  config.activate(admin, bundle.ref, f.bundle.ref);
  const authority = createLocalProjectAuthority(f.db);
  authority.createActor({ id: "other-reviewer", kind: "human" });
  authority.grantRole("other-reviewer", projectId, "approver");
  const sources = createSourceImports(f.db);
  const changes = createSourceChanges(f.db);
  const entities = createKnowledgeEntityStore(f.db);
  const assertions = createKnowledgeAssertionStore(f.db);
  const item = {
    key: "references",
    title: "Project requirements",
    text: "Initial design",
  };
  const before = sources.manual(projectId, item);
  const decision = entities.create(projectId, {
    schemaVersion: 0,
    id: "settlement-decision",
    kind: "decision",
    name: "Settlement decision",
    sources: [before.snapshot.ref],
  });
  const edge = assertions.saveRelationship(projectId, { id: review, kind: "human" }, "settlement-link", {
    schemaVersion: 0,
    subject: f.begin.workItem,
    object: decision.ref,
    predicate: "constrained_by",
    truthDomain: "intent",
    epistemicStatus: "confirmed",
    lifecycle: "active",
    freshness: "current",
    origin: "explicit",
    scope: [],
    provenance: [{ snapshot: before.snapshot.ref, locator: "manual:references" }],
  });
  const run = f.runtime.start(dev, f.begin);
  f.complete(f.lease("parse-intent"));
  f.complete(f.lease("discover-context"), {
    kind: "success",
    discovery: createContextDiscovery(f.db).compile(projectId, f.begin.workItem, bundle.ref),
  });
  const context = f.runtime.inspectContext(review, projectId, run.id);
  assert.ok(context);
  const after = sources.manual(projectId, { ...item, text: "Revised design" });
  assert.equal(sources.manual(projectId, { ...item, text: "Revised design" }).changed, false);
  assert.equal(changes.list(projectId, review, 0).changes.length, 1);
  const [change] = changes.list(projectId, review, 0).changes;
  assert.deepEqual(changes.attention(projectId, review), { pending: 1 });
  assert.deepEqual(changes.attention(projectId, dev), { pending: 0 });
  assert.deepEqual(changes.attention(projectId, "other-reviewer"), {
    pending: 0,
  });
  assert.deepEqual(changes.list(projectId, review, 0, "resolved").changes, []);
  assert.deepEqual(changes.list(projectId, dev, 0, "reviewable").changes, []);
  assert.deepEqual(
    changes.list(projectId, dev, 0, "open").changes.map(({ id }) => id),
    [change.id],
  );
  authority.revokeRole(review, projectId, "approver");
  assert.deepEqual(changes.attention(projectId, "other-reviewer"), {
    pending: 1,
  });
  assert.equal(changes.list(projectId, "other-reviewer", 0, "reviewable").changes[0].canReview, true);
  authority.grantRole(review, projectId, "approver");
  assert.deepEqual(change.before, before.snapshot.ref);
  assert.deepEqual(change.after, after.snapshot.ref);
  assert.equal(change.reviewer, review);
  assert.equal(changes.list(projectId, "other-reviewer", 0).changes[0].canReview, false);
  assert.deepEqual(
    change.impacts.find((impact) => impact.kind === "context"),
    {
      kind: "context",
      runId: run.id,
      workItem: f.begin.workItem,
      context: context.ref,
      configuration: bundle.ref,
      affected: edge.ref,
      pinnedSource: before.snapshot.ref,
      relationshipPath: [edge.ref],
    },
  );
  assert.ok(change.impacts.some((impact) => impact.kind === "entity" && impact.ref.id === decision.ref.id));
  assert.equal(f.runtime.inspectContext(review, projectId, run.id), undefined);
  assert.deepEqual(assertions.getRevision(projectId, edge.ref), edge);
  const replay = f.runtime.replayContext(review, projectId, run.id, context.ref);
  assert.ok(replay);
  assert.deepEqual(replay.context, context);
  assert.equal(replay.reanalysis.status, "matched");
  assert.deepEqual(replay.sources, [before.snapshot.ref]);
  assert.deepEqual(replay.staleSources, [before.snapshot.ref]);
  assert.deepEqual(replay.workflow, run.workflow);
  assert.deepEqual(replay.policy, run.policy);
  assert.ok(replay.uncapturedInputs.length > 0);
  config.activate(admin, f.bundle.ref, bundle.ref);
  assert.deepEqual(createWorkflowRuns(f.db).replayContext(dev, projectId, run.id, context.ref), replay);
  config.activate(admin, bundle.ref, f.bundle.ref);
  assert.throws(() => f.runtime.replayContext(review, "other-project", run.id, context.ref), /unavailable/);
  assert.equal(f.runtime.replayContext(review, projectId, run.id, after.snapshot.ref), undefined);
  const tamperContext = f.db.prepare("UPDATE sdd_workflow_context_sessions SET bundle = ? WHERE run_id = ?");
  tamperContext.run(JSON.stringify({ ...context, missing: ["Changed"] }), run.id);
  assert.equal(f.runtime.replayContext(review, projectId, run.id, context.ref), undefined);
  tamperContext.run(JSON.stringify(context), run.id);
  const answer = {
    after: change.after,
    decision: "reviewed" as const,
    rationale: "Request reanalysis",
  };
  assert.equal(changes.resolve(projectId, dev, change.id, answer).status, "forbidden");
  assert.equal(changes.resolve(projectId, "other-reviewer", change.id, answer).status, "forbidden");
  assert.equal(changes.resolve("other-project", review, change.id, answer).status, "forbidden");
  assert.equal(
    changes.resolve(projectId, review, change.id, {
      ...answer,
      after: change.before,
    }).status,
    "conflict",
  );
  const resolved = changes.resolve(projectId, review, change.id, answer);
  assert.equal(resolved.status, "ok");
  assert.deepEqual(changes.attention(projectId, review), { pending: 0 });
  assert.deepEqual(changes.list(projectId, review, 0, "reviewable").changes, []);
  assert.deepEqual(
    changes.list(projectId, review, 0, "resolved").changes.map(({ id }) => id),
    [change.id],
  );
  assert.deepEqual(changes.resolve(projectId, review, change.id, answer), resolved);
  assert.equal(
    changes.resolve(projectId, review, change.id, {
      ...answer,
      rationale: "Changed decision",
    }).status,
    "conflict",
  );
  assert.equal(f.runtime.inspectContext(review, projectId, run.id), undefined);
  assert.deepEqual(entities.get(projectId, decision.ref.id), decision);
  writeTransaction(f.db, () => sources.restrictImported(projectId, "manual", item.key));
  assert.equal(f.runtime.replayContext(review, projectId, run.id, context.ref), undefined);
});

test("revising a pinned decision queues review and blocks the old execution context", (t) => {
  const f = fixture(t);
  const sources = createSourceImports(f.db);
  const { snapshot } = sources.manual(projectId, {
    key: "decision-policy",
    title: "Settlement Policy",
    text: "Settlement rules for both reviewed versions",
  });
  const entity = createKnowledgeEntityStore(f.db).create(projectId, {
    schemaVersion: 0,
    id: "settlement-policy",
    kind: "decision",
    name: "Approved Settlement Policy",
  });
  const assertions = createKnowledgeAssertionStore(f.db);
  const actor = { id: review, kind: "human" } as const;
  const provenance = [{ snapshot: snapshot.ref, locator: "manual:decision-policy" }];
  const link = assertions.saveRelationship(projectId, actor, "settlement-rule", {
    schemaVersion: 0,
    subject: f.begin.workItem,
    object: entity.ref,
    predicate: "constrained_by",
    truthDomain: "intent",
    epistemicStatus: "confirmed",
    lifecycle: "active",
    freshness: "current",
    origin: "explicit",
    scope: [],
    provenance,
  });
  const decision = {
    schemaVersion: 0,
    truthDomain: "intent",
    subject: entity.ref,
    provenance,
    statement: "Approve same-day settlement",
  } as const;
  const before = assertions.confirmVisibleClaim(projectId, review, {
    id: "settlement-choice",
    proposal: { ...decision, provenance },
  });
  const run = f.runtime.start(dev, f.begin);
  const waiting = f.proposal();
  const reviewView = f.runtime.inspectReview(review, projectId, run.id);
  const context = reviewView.context;
  assert.ok(context && reviewView.contextReady);
  assert.deepEqual(
    context.mandatory.find((entry) => entry.selectionReason === "decision"),
    {
      ref: before.ref,
      citations: provenance,
      relationshipPath: [link.ref],
      selectionReason: "decision",
      summary: {
        kind: "decision",
        name: "Approved Settlement Policy",
        statement: "Approve same-day settlement",
        epistemicStatus: "confirmed",
        freshness: "current",
      },
    },
  );
  f.runtime.answer(review, f.gate(waiting, "approve", f.ticket()));
  const executableTickets = f.db.prepare("SELECT document FROM sdd_executable_tickets WHERE project_id = ?");
  const approvals = executableTickets.all(projectId);
  assert.equal(approvals.length, 1);
  const request = {
    id: before.ref.id,
    reviewed: before.ref,
    proposal: {
      ...decision,
      provenance,
      statement: "Require next-day settlement",
    },
  };
  const after = assertions.confirmVisibleClaim(projectId, review, request);
  assert.throws(() => assertions.confirmVisibleClaim(projectId, review, request), /revision has changed/);
  const queue = createSourceChanges(f.db);
  const entries = queue.list(projectId, review, 0).changes;
  assert.equal(entries.length, 1);
  const [change] = entries;
  assert.ok("kind" in change && change.kind === "decision");
  assert.deepEqual(queue.attention(projectId, review), { pending: 1 });
  assert.deepEqual(queue.attention(projectId, "unrelated"), { pending: 0 });
  assert.deepEqual(queue.list(projectId, review, 0, "reviewable").changes, entries);
  assert.deepEqual(change.before, before.ref);
  assert.deepEqual(change.after, after.ref);
  assert.equal(change.previousDecision, before.statement);
  assert.equal(change.replacementDecision, after.statement);
  assert.deepEqual(change.impacts, [
    {
      kind: "context",
      runId: run.id,
      workItem: run.workItem,
      context: context.ref,
      configuration: run.configuration,
      affected: before.ref,
      relationshipPath: [link.ref],
    },
  ]);
  assert.deepEqual(f.runtime.replayContext(review, projectId, run.id, context.ref)?.context, context);
  assert.equal(
    queue.resolve(projectId, dev, change.id, {
      after: after.ref,
      decision: "reviewed",
      rationale: "Review settlement changes",
    }).status,
    "forbidden",
  );
  const input = {
    after: after.ref,
    decision: "reviewed",
    rationale: "Review settlement changes",
  } as const;
  const resolution = queue.resolve(projectId, review, change.id, input);
  assert.equal(resolution.status, "ok");
  assert.deepEqual(queue.resolve(projectId, review, change.id, input), resolution);
  assert.equal(f.runtime.inspectReview(review, projectId, run.id).contextReady, false);
  assert.deepEqual(executableTickets.all(projectId), approvals);
  assert.equal(f.runtime.claim(f.runner, projectId), undefined);
  assert.equal(f.runtime.inspect(dev, run.id).run.state, "held");
  assert.deepEqual(assertions.getRevision(projectId, before.ref), before);
  writeTransaction(f.db, () => sources.restrictImported(projectId, "manual", "decision-policy"));
  assert.deepEqual(queue.list(projectId, review, 0), {
    changes: [],
    hasMore: false,
  });
  assert.equal(queue.resolve(projectId, review, change.id, input).status, "not_found");
});

test("adding or archiving a decision link queues the affected context for review", (t) => {
  const f = fixture(t);
  const project = f.begin.projectId;
  const source = createSourceImports(f.db).manual(project, {
    key: "routing-policy",
    title: "Routing policy",
    text: "Routing policy was approved",
  });
  const entities = createKnowledgeEntityStore(f.db);
  const material = createSourceImports(f.db).manual(project, {
    key: "routing-decision-note",
    title: "Routing decision notes",
    text: "Notes used to identify the applicable decision",
  });
  const entity = entities.create(project, {
    id: "routing-decision",
    kind: "decision",
    schemaVersion: 0,
    name: "Routing decision",
    sources: [material.snapshot.ref],
  });
  const provenance = [{ snapshot: source.snapshot.ref, locator: "manual:routing-policy" }];
  const assertions = createKnowledgeAssertionStore(f.db);
  const component = entities.create(project, {
    id: "routing-module",
    kind: "module",
    schemaVersion: 0,
    name: "Routing module",
  });
  const path = assertions.saveRelationship(project, { id: review, kind: "human" }, "routing-target", {
    schemaVersion: 0,
    subject: f.begin.workItem,
    object: component.ref,
    predicate: "touches",
    truthDomain: "intent",
    epistemicStatus: "confirmed",
    lifecycle: "active",
    freshness: "current",
    origin: "explicit",
    scope: [],
    provenance,
  });
  const choice = assertions.confirmVisibleClaim(project, review, {
    id: "route-through-review",
    proposal: {
      schemaVersion: 0,
      subject: entity.ref,
      truthDomain: "intent",
      statement: "Route every deployment through review",
      provenance,
    },
  });

  const run = f.runtime.start(dev, f.begin);
  const waiting = f.proposal();
  const withoutLink = f.runtime.inspectContext(review, project, run.id);
  assert.ok(withoutLink);
  f.runtime.answer(review, f.gate(waiting, "approve", f.ticket()));
  const input = {
    operation: "link",
    id: "routing-policy-link",
    subject: component.ref,
    decision: entity.ref,
    provenance,
  } as const;
  assert.throws(
    () =>
      assertions.confirmVisibleDecisionLink(project, dev, {
        ...input,
        provenance,
      }),
    /not authorized/,
  );
  const link = assertions.confirmVisibleDecisionLink(project, review, {
    ...input,
    provenance,
  });
  const changes = createSourceChanges(f.db);
  const [addition] = changes.list(project, review, 0, "reviewable").changes;
  assert.ok("kind" in addition && addition.kind === "decision_link");
  assert.equal(addition.before, undefined);
  assert.deepEqual(addition.after, link.ref);
  assert.equal(addition.impacts[0].runId, run.id);
  assert.deepEqual(addition.impacts[0].context, withoutLink.ref);
  assert.deepEqual(addition.impacts[0].relationshipPath, [path.ref, link.ref]);
  assert.equal(f.runtime.claim(f.runner, project), undefined);
  assert.equal(f.runtime.inspect(dev, run.id).run.state, "held");

  const newRun = f.runtime.start(dev, { ...f.begin, requestId: "linked-run" });
  f.proposal();
  const withLink = f.runtime.inspectContext(review, project, newRun.id);
  assert.ok(withLink);
  assert.ok(withLink.mandatory.some(({ ref }) => ref.contentHash === choice.ref.contentHash));
  const archived = assertions.confirmVisibleDecisionLink(project, review, {
    operation: "archive",
    reviewed: link.ref,
  });
  assert.deepEqual(archived.supersedes, link.ref);
  const removal = changes
    .list(project, review, 0, "reviewable")
    .changes.find((change) => change.after.contentHash === archived.ref.contentHash);
  assert.ok(removal && "kind" in removal && removal.kind === "decision_link");
  assert.deepEqual(removal.before, link.ref);
  assert.equal(removal.lifecycle, "archived");
  assert.deepEqual(
    removal.impacts.map(({ runId, context }) => ({ runId, context })),
    [{ runId: newRun.id, context: withLink.ref }],
  );
  assert.deepEqual(f.runtime.replayContext(review, project, newRun.id, withLink.ref)?.context, withLink);
  assert.equal(f.runtime.inspectReview(review, project, newRun.id).contextReady, false);
  assert.deepEqual(changes.attention(project, review), { pending: 2 });
  const resolution = changes.resolve(project, review, removal.id, {
    after: archived.ref,
    decision: "reviewed",
    rationale: "Confirmed retirement of this decision link",
  });
  assert.equal(resolution.status, "ok");
  assert.deepEqual(changes.attention(project, review), { pending: 1 });
  const { ref: pathRef, supersedes: _supersedes, ...pathFields } = path;
  assertions.saveRelationship(
    project,
    { id: review, kind: "human" },
    pathRef.id,
    { ...pathFields, scope: ["restricted"] },
    pathRef,
  );
  assert.ok(changes.list(project, review, 0).changes.every(({ impacts }) => !impacts.length));
  writeTransaction(f.db, () => createSourceImports(f.db).restrictImported(project, "manual", "routing-decision-note"));
  assert.deepEqual(changes.list(project, review, 0).changes, []);
  assert.deepEqual(changes.attention(project, review), { pending: 0 });
});

test("reanalysis uses the historical discovery time and checks the archive digest", (t) => {
  t.mock.timers.enable({
    apis: ["Date"],
    now: new Date("2026-12-15T12:00:00Z"),
  });
  const f = fixture(t);
  const run = f.runtime.start(dev, f.begin);
  const entity = createKnowledgeEntityStore(f.db).create(projectId, {
    id: "temporary-invariant",
    kind: "invariant",
    name: "Temporary release requirement",
    schemaVersion: 0,
  });
  const source = createSourceImports(f.db).manual(projectId, {
    key: "release-time",
    title: "Release requirement",
    text: "Requirement expires the next day",
  });
  createKnowledgeAssertionStore(f.db).saveRelationship(
    projectId,
    { id: review, kind: "human" },
    "temporary-constraint",
    {
      schemaVersion: 0,
      subject: run.workItem,
      object: entity.ref,
      predicate: "constrained_by",
      truthDomain: "intent",
      epistemicStatus: "confirmed",
      lifecycle: "active",
      freshness: "current",
      scope: [],
      origin: "explicit",
      validUntil: "2026-12-16T12:00:00Z",
      provenance: [{ snapshot: source.snapshot.ref, locator: "manual:release-time" }],
    },
  );
  f.proposal();
  const context = f.runtime.inspectContext(review, projectId, run.id);
  assert.ok(context?.reanalysisInputs?.state === "archived");
  assert.equal(context.mandatory.length, 1);
  const archive = context.reanalysisInputs;
  t.mock.timers.setTime(Date.parse("2026-12-17T12:00:00Z"));
  const current = createContextDiscovery(f.db).compile(projectId, run.workItem, run.configuration);
  assert.deepEqual(current.mandatory, []);
  assert.equal(f.runtime.inspectReview(review, projectId, run.id).contextReady, false);
  assert.deepEqual(f.runtime.replayContext(review, projectId, run.id, context.ref)?.reanalysis, {
    status: "matched",
    asOf: "2026-12-15T12:00:00.000Z",
  });

  const second = f.runtime.start(dev, {
    ...f.begin,
    requestId: "after-validity",
  });
  f.proposal();
  const laterContext = f.runtime.inspectContext(review, projectId, second.id);
  assert.ok(laterContext?.reanalysisInputs?.state === "archived");
  assert.equal(laterContext.reanalysisInputs.graphHash, archive.graphHash);
  assert.notEqual(laterContext.reanalysisInputs.asOf, archive.asOf);
  const sameGraph = f.db.prepare("SELECT count(*) AS count FROM sdd_context_replay_graphs WHERE project_id = ?");
  assert.equal(sameGraph.get(projectId)?.count, 1);
  f.db
    .prepare("UPDATE sdd_context_replay_graphs SET document = '{}' WHERE project_id = ? AND content_hash = ?")
    .run(projectId, archive.graphHash);
  const tampered = f.runtime.replayContext(review, projectId, run.id, context.ref);
  assert.deepEqual(tampered?.context, context);
  assert.deepEqual(tampered?.reanalysis, {
    status: "unavailable",
    reason: "archive_integrity",
  });

  const { ref, reanalysisInputs: _archive, ...legacyBody } = context;
  const { contentHash: _hash, ...identity } = ref;
  const legacy = {
    ...legacyBody,
    ref: {
      ...identity,
      contentHash: hashJson({ ...legacyBody, ref: identity }),
    },
  };
  f.db
    .prepare("UPDATE sdd_workflow_context_sessions SET bundle = ? WHERE run_id = ?")
    .run(JSON.stringify(legacy), run.id);
  assert.deepEqual(f.runtime.replayContext(review, projectId, run.id, legacy.ref)?.reanalysis, {
    status: "unavailable",
    reason: "legacy_context",
  });
});

test("exceeding archive limits preserves the captured context and its readiness", (t) => {
  const f = fixture(t);
  createKnowledgeProvenanceStore(f.db).addSnapshot(projectId, {
    schemaVersion: 0,
    ref: {
      id: "unused-large-snapshot",
      revision: 1,
      contentHash: "a".repeat(64),
    },
    origin: "document",
    locator: "x".repeat(2 * 1024 * 1024),
    fetchedAt: f.clock().toISOString(),
    permissionScope: [],
  });
  const run = f.runtime.start(dev, f.begin);
  f.proposal();
  const detail = f.runtime.inspectReview(review, projectId, run.id);
  assert.ok(detail.context && detail.contextReady);
  assert.deepEqual(f.runtime.replayContext(review, projectId, run.id, detail.context.ref)?.reanalysis, {
    status: "unavailable",
    reason: "capture_limit",
  });
});

test("restricting an imported source redacts Work Item details and blocks context readiness", (t) => {
  const f = fixture(t);
  const sources = createSourceImports(f.db);
  const { snapshot } = sources.ingest(projectId, {
    provider: "jira-tenant",
    externalKey: "PILOT-7",
    origin: "issue_tracker",
    title: "Private project details",
    text: "Private project details",
    locator: "https://example.invalid/browse/PILOT-7",
    permissionScope: [],
  });
  const item = createKnowledgeEntityStore(f.db).create(projectId, {
    schemaVersion: 0,
    id: "jira-work",
    kind: "work_item",
    name: "Private project details",
    description: "Description copied from Jira",
    sources: [snapshot.ref],
  });
  assert.equal(f.runtime.reviewInbox(review, projectId).unstarted[0].title, item.name);
  const run = f.runtime.start(dev, { ...f.begin, workItem: item.ref });
  assert.equal(f.runtime.inspectReview(review, projectId, run.id).item.name, item.name);
  writeTransaction(f.db, () => sources.restrictImported(projectId, "jira-tenant", "PILOT-7"));
  const unstarted = createKnowledgeEntityStore(f.db).create(projectId, {
    schemaVersion: 0,
    id: "restricted-unstarted",
    kind: "work_item",
    name: "Restricted inbox title",
    sources: [snapshot.ref],
  });
  assert.ok(!f.runtime.reviewInbox(review, projectId).unstarted.some(({ ref }) => ref.id === unstarted.ref.id));
  const detail = f.runtime.inspectReview(review, projectId, run.id);
  assert.equal(detail.item.name, "Restricted Work Item");
  assert.equal(detail.item.description, undefined);
  assert.equal(f.runtime.reviewInbox(review, projectId).runs[0].title, item.ref.id);
  const discovery = createContextDiscovery(f.db).inSnapshot(projectId, item.ref, run.configuration);
  assert.ok(discovery.missing.includes("A pinned Work Item source is stale or restricted"));
});

test("a replaced Work Item source links to context without a graph citation", (t) => {
  const f = fixture(t);
  const sources = createSourceImports(f.db);
  const input = {
    key: "direct-input",
    title: "Requirements",
    text: "Original design",
  };
  const before = sources.manual(projectId, input);
  const item = createKnowledgeEntityStore(f.db).create(projectId, {
    schemaVersion: 0,
    id: "direct-work",
    kind: "work_item",
    name: "Work Item with a direct source",
    sources: [before.snapshot.ref],
  });
  const run = f.runtime.start(dev, { ...f.begin, workItem: item.ref });
  f.complete(f.lease("parse-intent"));
  f.complete(f.lease("discover-context"), {
    kind: "success",
    discovery: createContextDiscovery(f.db).compile(projectId, item.ref, run.configuration),
  });
  const context = f.runtime.inspectContext(review, projectId, run.id);
  assert.ok(context);
  assert.deepEqual(context.mandatory, []);
  sources.manual(projectId, { ...input, text: "Revised design" });
  const [change] = createSourceChanges(f.db).list(projectId, review, 0).changes;
  assert.deepEqual(
    change.impacts.find((impact) => impact.kind === "context"),
    {
      kind: "context",
      runId: run.id,
      workItem: item.ref,
      context: context.ref,
      configuration: run.configuration,
      affected: item.ref,
      pinnedSource: before.snapshot.ref,
      relationshipPath: [],
    },
  );
});
type Lease = NonNullable<ReturnType<ReturnType<typeof createWorkflowRuns>["claim"]>>;
type Completion = Parameters<ReturnType<typeof createWorkflowRuns>["complete"]>[1]["result"];
type Answer = Parameters<ReturnType<typeof createWorkflowRuns>["answer"]>[1];
type Run = Lease["run"];

function fixture(
  t: TestContext,
  withRetry = false,
  withInvariant = false,
  verification?: ProjectManifest["technologyProfiles"][number]["verification"],
  waiverMaxHours?: number,
) {
  const directory = mkdtempSync(join(tmpdir(), "sdd-runtime-"));
  const path = join(directory, "workflow.sqlite");
  let db = new DatabaseSync(path);
  t.after(() => {
    db.close();
    rmSync(directory, { recursive: true, force: true });
  });
  writeTransaction(db, () => applySddMigrations(db));
  const initialized = initProject(directory, { id: projectId, name: "Workflow runtime" }, () => {});
  const initial = initialized.bundle;
  assert.ok(initial);
  const manifest = initial.manifest;
  if (verification) {
    manifest.repositories[0].path = "repo";
    manifest.technologyProfiles[0].verification = verification;
  }
  if (withInvariant) {
    manifest.rules.push({
      id: "accounting-rule",
      description: "Account activity is verified",
      ticketTypes: ["proposal"],
      severity: "required",
    });
    manifest.invariants.push({
      id: "accounting-invariant",
      statement: "Totals are reconciled",
      rules: ["accounting-rule"],
      verificationMethod: "accounting-tests",
      ...(waiverMaxHours && { waiverMaxHours }),
    });
  }
  const workflow = initial.workflows[0].definition;
  if (withRetry) {
    workflow.steps[0].timeoutMs = 100;
    workflow.steps[0].retry = { attempts: 2, delayMs: 50 };
  }
  const compiled = compileProjectConfig(manifest, new Map([[manifest.workflows[0].file, workflow]]));
  assert.ok(compiled.bundle);
  const bundle = compiled.bundle;
  const identity = createLocalProjectAuthority(db);
  const seed = { ...bundle.ref, contentHash: "a".repeat(64) };
  identity.putProject({ id: projectId, policy: seed, configuration: seed });
  identity.putProject({
    id: "other-project",
    policy: seed,
    configuration: seed,
  });
  for (const id of [admin, dev, review]) identity.createActor({ id, kind: "human" });
  identity.createActor({ id: "runner-1", kind: "runner" });
  identity.grantRole(admin, projectId, "project_admin");
  identity.grantRole(dev, projectId, "developer");
  identity.grantRole(review, projectId, "approver");

  const config = createProjectConfigStore(db);
  config.stage(admin, bundle);
  config.activate(admin, bundle.ref, seed);
  const work = createKnowledgeEntityStore(db).create(projectId, {
    schemaVersion: 0,
    id: "work-1",
    kind: "work_item",
    name: "A durable workflow",
  });
  const credentials = createMachineCredentials(db);
  const credential = credentials.issue({
    actorId: "runner-1",
    projectId,
    actions: ["workflow.execute", "evidence.verify", "project.read"],
    expiresAt: "2100-01-01T00:00:00Z",
  });
  const principal = credentials.authenticate(credential.token, projectId, "workflow.execute");
  assert.ok(principal);
  const runner = principal;

  let now = Date.parse("2026-12-14T00:00:00Z");
  const clock = () => new Date(now);
  const blobs = createArtifactBlobs(join(directory, verification ? "sdd-artifacts" : "runtime-artifacts"));
  const artifacts = () => createArtifacts(db, blobs, clock);
  let runtime = createWorkflowRuns(db, clock, artifacts());
  const begin = {
    projectId,
    workflowId: workflow.id,
    workItem: work.ref,
    requestId: "start",
  };

  function lease(expected: string) {
    const current = runtime.claim(runner, projectId);
    assert.ok(current);
    assert.equal(current.action, expected);
    return current;
  }
  function complete(current: Lease, result: Completion = { kind: "success" }) {
    return runtime.complete(runner, {
      runId: current.run.id,
      leaseId: current.leaseId,
      requestId: `complete-${current.run.ordinal}-${current.run.attempt}`,
      result,
    });
  }
  function gate(run: Run, decision: Answer["decision"], executableTicket?: Answer["executableTicket"]) {
    return {
      decision,
      requestId: `answer-${run.ordinal}`,
      checkpoint: { runId: run.id, step: run.ordinal, version: run.version },
      executableTicket,
    };
  }
  function ticket(graphReferences: (typeof work.ref)[] = []) {
    const policy = createLocalProjectAuthority(db).authorize(review, projectId, "ticket.approve");
    assert.ok(policy);
    const draft = agentTicket.parse({
      schemaVersion: 0,
      kind: "agent_ticket",
      ref: { ...seed, id: "draft-1" },
      workItem: work.ref,
      solution: "Run the approved steps once",
      citations: [],
      repositoryObservations: [],
      graphReferences,
      assumptions: [],
      conflicts: [],
      risks: [],
      acceptanceCriteria: ["Run finishes"],
      verificationPlan: ["Verify local output"],
      executionPlan: ["Execute test action"],
    });
    draft.ref.contentHash = agentTicketHash(draft);
    const store = createAgentTicketReviewStore(db);
    store.stageReview({
      projectId,
      artifact: draft,
      state: "needs_review",
      pins: policy,
    });
    const approved = approveAgentTicket(
      store,
      createLocalProjectAuthority(db).approvalAuthority,
      { id: review, kind: "human" },
      { decision: "approve", reviewed: draft.ref },
    );
    assert.equal(approved.ok, true);
    if (!approved.ok) throw new Error("Fixture approval failed");
    return approved.ticket.ref;
  }
  function proposal() {
    complete(lease("parse-intent"));
    complete(lease("discover-context"), {
      kind: "success",
      discovery: createContextDiscovery(db).compile(projectId, work.ref, bundle.ref),
    });
    return complete(lease("write-proposal"));
  }

  return {
    get runtime() {
      return runtime;
    },
    get db() {
      return db;
    },
    restart() {
      db.close();
      db = new DatabaseSync(path);
      runtime = createWorkflowRuns(db, clock, artifacts());
    },
    tick(ms: number) {
      now += ms;
    },
    runner,
    artifacts,
    directory,
    path,
    clock,
    begin,
    bundle,
    lease,
    complete,
    gate,
    ticket,
    proposal,
  };
}

test("observed Git baselines are checked before managed execution", (t) => {
  const f = fixture(t, false, false, [
    {
      id: "regular-check",
      kind: "path",
      enforcement: "block",
      forbiddenPaths: [".sdd"],
    },
  ]);
  const repo = join(f.directory, "repo");
  mkdirSync(repo);
  const git = (...args: string[]) =>
    execFileSync(
      "git",
      ["-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "-c", "commit.gpgsign=false", ...args],
      { cwd: repo, encoding: "utf8" },
    ).trim();
  const file = join(repo, "ledger.txt");
  git("init", "-q");
  writeFileSync(file, "base");
  git("add", ".");
  git("commit", "-qm", "base");
  const baseCommit = git("rev-parse", "HEAD");
  function commit(text: string) {
    writeFileSync(file, text);
    git("commit", "-qam", text);
  }
  commit("reviewed");
  const authority = createLocalProjectAuthority(f.db);
  const owner = `${projectId}:owner`;
  authority.createActor({ id: owner, kind: "human" });
  authority.grantRole(owner, projectId, "project_admin");
  authority.grantRole(owner, projectId, "developer");
  const credential = join(f.directory, "git-observer-session.json");
  provisionLocalSession(f.db, projectId, credential);
  const session = readLocalSession(credential);
  function observe() {
    return observeLocalGit(f.db, f.directory, session, {
      workItem: f.begin.workItem,
      repository: "main",
      baseCommit,
    });
  }
  const first = observe();
  const executable = f.ticket();
  const runtime = createWorkflowRuns(f.db, f.clock, f.artifacts(), (path) => readCleanGitHead(f.directory, path));
  function approve(requestId: string) {
    const run = runtime.start(dev, { ...f.begin, requestId });
    const waiting = f.proposal();
    runtime.answer(review, f.gate(waiting, "approve", executable));
    return run;
  }
  function outcome(run: Run) {
    return runtime.policyAudit(admin, projectId, run.id).decisions.map(({ reason }) => reason);
  }
  function lease() {
    const work = runtime.claim(f.runner, projectId);
    assert.ok(work?.effect);
    return { ...work, effect: work.effect };
  }
  function finish(work: ReturnType<typeof lease>, result: Completion) {
    return runtime.complete(f.runner, {
      runId: work.run.id,
      leaseId: work.leaseId,
      requestId: "execution-completion",
      result,
    });
  }

  const beforeQueue = approve("git-queue");
  assert.equal(runtime.previewEffect(admin, projectId, beforeQueue.id)?.decision.outcome, "allow");
  assert.equal(
    createWorkflowRuns(f.db).previewEffect(admin, projectId, beforeQueue.id)?.decision.reason,
    "repository_head_unavailable",
  );
  writeFileSync(file, "uncommitted");
  assert.equal(runtime.previewEffect(admin, projectId, beforeQueue.id)?.decision.reason, "repository_head_unavailable");
  commit("new commit before queue");
  assert.equal(runtime.claim(f.runner, projectId), undefined);
  assert.equal(runtime.inspect(dev, beforeQueue.id).run.state, "held");
  assert.ok(outcome(beforeQueue).includes("repository_head_changed"));
  assert.equal(createSourceChanges(f.db).list(projectId, review, 0).changes.length, 0);

  const second = observe();
  assert.ok(second.source.changed);
  const [change] = createSourceChanges(f.db).list(projectId, review, 0).changes;
  assert.deepEqual(change.before, first.source.snapshot.ref);
  assert.deepEqual(change.after, second.source.snapshot.ref);
  assert.ok(change.impacts.some((impact) => impact.kind === "context" && impact.runId === beforeQueue.id));
  const beforeDispatch = approve("git-dispatch");
  const pending = lease();
  commit("new commit before dispatch");
  assert.throws(
    () => runtime.authorizeEffect(f.runner, pending.run.id, pending.leaseId, pending.effect.capability),
    /repository_head_changed/,
  );
  assert.equal(finish(pending, { kind: "failure", code: "effect_authorization_failed" }).state, "held");
  assert.ok(outcome(beforeDispatch).includes("repository_head_changed"));

  observe();
  const skippedDispatch = approve("git-skipped");
  assert.equal(finish(lease(), { kind: "success" }).state, "held");
  assert.ok(outcome(skippedDispatch).includes("repository_head_check_missing"));

  approve("git-matched");
  const allowed = lease();
  runtime.authorizeEffect(f.runner, allowed.run.id, allowed.leaseId, allowed.effect.capability);
  commit("work produced by the executor");
  assert.equal(finish(allowed, { kind: "success" }).step, "verify");
});

test("an approved Git worktree isolates execution and supplies verification evidence", async (t) => {
  const { createLocalWorkflowWorker } = await import("../../../sdd/persistence/local-workflow-worker.ts");
  const f = fixture(
    t,
    false,
    true,
    [
      {
        id: "accounting-tests",
        kind: "path",
        enforcement: "block",
        forbiddenPaths: [".sdd"],
      },
    ],
    8,
  );
  const repository = join(f.directory, "repo");
  mkdirSync(repository);
  function git(path: string, ...args: string[]) {
    return execFileSync(
      "git",
      ["-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "-c", "commit.gpgsign=false", ...args],
      { cwd: path, encoding: "utf8" },
    ).trim();
  }
  git(repository, "init", "-q");
  git(repository, "config", "user.name", "Fixture");
  git(repository, "config", "user.email", "fixture@example.invalid");
  const ledger = join(repository, "ledger.txt");
  writeFileSync(ledger, "initial");
  git(repository, "add", ".");
  git(repository, "commit", "-qm", "initial");
  const initial = git(repository, "rev-parse", "HEAD");
  writeFileSync(ledger, "observed");
  git(repository, "commit", "-qam", "observed");
  const sourceBranch = git(repository, "branch", "--show-current");
  const authority = createLocalProjectAuthority(f.db);
  const owner = `${projectId}:owner`;
  authority.createActor({ id: owner, kind: "human" });
  authority.grantRole(owner, projectId, "project_admin");
  authority.grantRole(owner, projectId, "developer");
  const credential = join(f.directory, "worktree-owner.json");
  authority.grantRole(owner, projectId, "approver");
  provisionLocalSession(f.db, projectId, credential);
  const observation = observeLocalGit(f.db, f.directory, readLocalSession(credential), {
    repository: "main",
    workItem: f.begin.workItem,
    baseCommit: initial,
  });
  const run = f.runtime.start(dev, f.begin);
  const input = join(f.directory, "worktree-input.json");
  function invoke(command: string, args: unknown, runId = run.id) {
    writeFileSync(input, JSON.stringify(args));
    return spawnSync(
      process.execPath,
      [
        scriptPath(new URL("../../../sdd/cli.mjs", import.meta.url)),
        command,
        "--root",
        f.directory,
        "--input",
        input,
        "--run",
        runId,
        "--credential-file",
        credential,
        "--json",
      ],
      { env: { ...process.env, SDD_DB: f.path }, encoding: "utf8" },
    );
  }
  const prepare = () => invoke("git-prepare", { repository: "main" });
  assert.notEqual(prepare().status, 0);
  assert.equal(git(repository, "worktree", "list", "--porcelain").split("worktree ").length, 2);
  const waiting = f.proposal();
  const requirement = createKnowledgeEntityStore(f.db).create(projectId, {
    id: "ledger-requirement",
    schemaVersion: 0,
    kind: "requirement",
    name: "Approved ledger requirement",
  });
  const executable = f.ticket([requirement.ref]);
  f.runtime.answer(review, f.gate(waiting, "approve", executable));
  writeFileSync(ledger, "local edits before preparation");
  assert.notEqual(prepare().status, 0);
  assert.equal(git(repository, "status", "--porcelain"), "M ledger.txt");
  writeFileSync(ledger, "observed");
  const first = prepare();
  assert.equal(first.status, 0, [first.stdout, first.stderr].join("\n"));
  const plan = JSON.parse(first.stdout);
  t.after(() => rmSync(dirname(plan.path), { recursive: true, force: true }));
  assert.deepEqual(plan.executable, executable);
  assert.equal(plan.baseCommit, observation.observation.commit);
  assert.equal(git(plan.path, "branch", "--show-current"), plan.branch);
  assert.deepEqual(JSON.parse(prepare().stdout), plan);
  assert.equal(f.runtime.inspect(dev, run.id).events.filter(({ type }) => type === "git.worktree.prepared").length, 1);
  assert.equal(git(repository, "branch", "--show-current"), sourceBranch);

  writeFileSync(ledger, "local edits while executing");
  const worker = createLocalWorkflowWorker(
    f.db,
    f.directory,
    projectId,
    f.runner,
    f.artifacts(),
    new Map([
      [
        "execute-approved-revision",
        {
          mode: "effect",
          execute(work) {
            assert.deepEqual(work.effect?.worktrees, [
              {
                repository: "main",
                path: plan.path,
                branch: plan.branch,
                baseCommit: plan.baseCommit,
              },
            ]);
            writeFileSync(join(plan.path, "ledger.txt"), "isolated implementation");
            git(plan.path, "add", "ledger.txt");
            return { kind: "success" };
          },
        },
      ],
    ]),
  );
  assert.equal((await worker())?.step, "verify");
  const commitPreparation = {
    repository: "main",
    message: "Isolated implementation",
  };
  writeFileSync(join(plan.path, "ledger.txt"), "unstaged work");
  assert.notEqual(invoke("git-commit-prepare", commitPreparation).status, 0);
  writeFileSync(join(plan.path, "ledger.txt"), "isolated implementation");
  const preview = invoke("git-commit-prepare", commitPreparation);
  assert.equal(preview.status, 0, [preview.stdout, preview.stderr].join("\n"));
  const candidate = JSON.parse(preview.stdout);
  const commit = candidate.commit;
  assert.equal(git(plan.path, "rev-parse", "HEAD"), plan.baseCommit);
  assert.equal(git(plan.path, "diff", "--cached", "--name-only"), "ledger.txt");
  assert.match(git(plan.path, "show", "-s", "--format=%B", commit), new RegExp(executable.id));
  assert.deepEqual(JSON.parse(invoke("git-commit-prepare", commitPreparation).stdout), candidate);
  assert.notEqual(
    invoke("git-commit", {
      repository: "main",
      commit,
      verificationEvidence: "unverified",
    }).status,
    0,
  );
  const matrix = f.runtime.inspectContext(review, projectId, run.id)?.invariantMatrix;
  assert.ok(matrix?.length);
  const waiver = invoke("waive-invariant", {
    requestId: "isolated-waiver",
    invariant: matrix[0].invariant,
    repository: "main",
    baseCommit: plan.baseCommit,
    rationale: "Review the exact isolated implementation",
    expiresAt: new Date(Date.now() + 60 * 60_000).toISOString(),
  });
  assert.equal(waiver.status, 0, waiver.stdout);
  assert.equal(JSON.parse(waiver.stdout).binding.commit, commit);
  const verified = invoke("verify", {
    repository: "main",
    baseCommit: plan.baseCommit,
    programs: {},
  });
  assert.equal(verified.status, 0, [verified.stdout, verified.stderr].join("\n"));
  const timeline = f.runtime.inspect(dev, run.id);
  const record = timeline.events.find(({ payload }) => payload.verificationEvidence);
  assert.ok(record?.payload.verificationEvidence);
  const proof = f
    .artifacts()
    .inspectRunEvidence(projectId, run.id, timeline.run.ordinal, String(record.payload.verificationEvidence));
  assert.equal(proof.binding.commit, commit);
  assert.equal(proof.binding.diffHash, candidate.diffHash);
  assert.equal(proof.binding.baseCommit, plan.baseCommit);
  assert.equal(git(plan.path, "rev-parse", "HEAD"), plan.baseCommit);
  assert.equal(git(repository, "rev-parse", "HEAD"), plan.baseCommit);
  assert.equal(git(repository, "status", "--porcelain"), "M ledger.txt");
  assert.equal(readFileSync(ledger, "utf8"), "local edits while executing");

  f.tick(Date.now() - f.clock().getTime());
  const deliveryInput = {
    repository: "main",
    verificationEvidence: String(record.payload.verificationEvidence),
    commit,
    implementations: [{ implementation: "main", intent: requirement.ref }],
  };
  assert.notEqual(invoke("git-deliver", deliveryInput).status, 0);
  assert.equal(f.runtime.inspectReview(review, projectId, run.id).commitApprovalPending, true);
  assert.throws(
    () => f.runtime.answer(review, f.gate(timeline.run, "approve", executable)),
    /verified Git commit must be approved/,
  );
  assert.notEqual(invoke("git-deliver", deliveryInput).status, 0);
  const commitInput = {
    repository: "main",
    commit,
    verificationEvidence: deliveryInput.verificationEvidence,
  };
  assert.notEqual(
    invoke("git-commit", {
      ...commitInput,
      verificationEvidence: "different-receipt",
    }).status,
    0,
  );
  writeFileSync(join(plan.path, "ledger.txt"), "changed after verification");
  git(plan.path, "add", "ledger.txt");
  assert.notEqual(invoke("git-commit", commitInput).status, 0);
  assert.equal(git(plan.path, "rev-parse", "HEAD"), plan.baseCommit);
  writeFileSync(join(plan.path, "ledger.txt"), "isolated implementation");
  git(plan.path, "add", "ledger.txt");
  const committed = invoke("git-commit", commitInput);
  assert.equal(committed.status, 0, [committed.stdout, committed.stderr].join("\n"));
  assert.equal(git(plan.path, "rev-parse", "HEAD"), commit);
  assert.equal(git(plan.path, "status", "--porcelain"), "");
  assert.deepEqual(JSON.parse(invoke("git-commit", commitInput).stdout), JSON.parse(committed.stdout));
  const commitReview = f.runtime.inspect(review, run.id).run;
  assert.equal(f.runtime.inspectReview(review, projectId, run.id).commitApprovalPending, undefined);
  f.runtime.answer(review, f.gate(commitReview, "approve", executable));
  assert.notEqual(invoke("git-deliver", { ...deliveryInput, commit: initial }).status, 0);
  assert.notEqual(
    invoke("git-deliver", {
      ...deliveryInput,
      implementations: [{ implementation: "main", intent: f.begin.workItem }],
    }).status,
    0,
  );
  const delivered = invoke("git-deliver", deliveryInput);
  assert.equal(delivered.status, 0, [delivered.stdout, delivered.stderr].join("\n"));
  const result = JSON.parse(delivered.stdout);
  assert.deepEqual(result.delivery.binding, proof.binding);
  assert.equal(result.delivery.branch, plan.branch);
  assert.deepEqual(result.delivery.paths, ["ledger.txt"]);
  const deliveredSource = createSourceImports(f.db).inspect(projectId, result.graph.source);
  assert.ok(deliveredSource);
  assert.equal(deliveredSource.snapshot.provider, "git-local-delivery");
  const observedDelivery = gitDeliveryObservation.parse(JSON.parse(deliveredSource.text));
  assert.equal(observedDelivery.commit, commit);
  assert.equal(observedDelivery.diffHash, proof.binding.diffHash);
  assert.deepEqual(observedDelivery.delivery, {
    runId: run.id,
    artifact: result.artifact,
    executable,
    branch: plan.branch,
    verificationEvidence: deliveryInput.verificationEvidence,
    implementations: deliveryInput.implementations,
  });
  const originalSource = createSourceImports(f.db).inspect(projectId, observation.source.snapshot.ref);
  assert.equal(originalSource?.freshness, "current");
  assert.equal(result.graph.touches.length, 1);
  const touch = createKnowledgeAssertionStore(f.db).getRevision(projectId, result.graph.touches[0]);
  assert.ok(touch && "predicate" in touch);
  assert.equal(touch.predicate, "touches");
  assert.equal(touch.truthDomain, "implementation");
  assert.deepEqual(touch.subject, f.begin.workItem);
  assert.equal(touch.object.id, "main");
  assert.deepEqual(touch.provenance[0].snapshot, result.graph.source);
  assert.equal(result.graph.implements.length, 1);
  const implementation = createKnowledgeAssertionStore(f.db).getRevision(projectId, result.graph.implements[0]);
  assert.ok(implementation && "predicate" in implementation);
  assert.equal(implementation.predicate, "implements");
  assert.equal(implementation.truthDomain, "implementation");
  assert.equal(implementation.epistemicStatus, "confirmed");
  assert.deepEqual(implementation.object, requirement.ref);
  assert.deepEqual(implementation.provenance[0].snapshot, result.graph.source);
  const pathDecision = f.runtime
    .policyAudit(admin, projectId, run.id)
    .decisions.find((entry) => entry.phase === "delivery" && entry.outcome === "allow");
  assert.equal(pathDecision?.changedPathsHash, hashJson(result.delivery.paths));
  assert.deepEqual(
    JSON.parse(Buffer.from(f.artifacts().read(review, projectId, result.artifact).bytes).toString()),
    result.delivery,
  );
  const completed = f.runtime.inspect(review, run.id);
  assert.equal(completed.run.state, "succeeded");
  assert.deepEqual(completed.events.at(-1)?.payload.localDelivery, result);
  const replay = f.runtime.replayContext(review, projectId, run.id, plan.context);
  assert.equal(replay?.reanalysis.status, "matched");
  const currentDiscovery = createContextDiscovery(f.db).compile(projectId, f.begin.workItem, f.bundle.ref);
  assert.ok(
    currentDiscovery.relevant.some((entry) =>
      entry.citations.some(({ snapshot }) => hashJson(snapshot) === hashJson(result.graph.source)),
    ),
  );
  assert.deepEqual(JSON.parse(invoke("git-deliver", deliveryInput).stdout), result);
  assert.equal(git(repository, "rev-parse", "HEAD"), plan.baseCommit);
  assert.equal(readFileSync(ledger, "utf8"), "local edits while executing");

  const other = f.runtime.start(dev, {
    ...f.begin,
    requestId: "second-worktree",
  });
  const next = f.proposal();
  f.runtime.answer(review, f.gate(next, "approve", executable));
  const rejected = invoke("git-prepare", { repository: "main" }, other.id);
  assert.notEqual(rejected.status, 0);
  assert.match(rejected.stdout, /worktree reserved by another run/);
});

test("the local verify CLI records command and path findings and only a passing receipt reaches delivery review", async (t) => {
  for (const scenario of ["pass", "block", "warn", "malformed", "waived", "test-cases", "missing-tdd", "execute-tdd"]) {
    const blocked = scenario === "block";
    const missingTdd = scenario === "missing-tdd";
    const executeTdd = scenario === "execute-tdd";
    const malformed = scenario === "malformed";
    const inconclusive = malformed || missingTdd;
    const waived = scenario === "waived";
    const cases =
      scenario === "test-cases" || missingTdd || executeTdd
        ? [{ id: "accounting.rounds-totals", outcome: "passed" }]
        : undefined;
    const protectedChange = blocked || scenario === "warn";
    await t.test(scenario, (t) => {
      const f = fixture(
        t,
        false,
        true,
        [
          {
            id: waived ? "baseline-tests" : "accounting-tests",
            kind: "command",
            enforcement: "block",
            program: "node",
            cwd: ".",
            timeoutMs: 3_000,
            ...(cases && { report: "test-cases", expectedTestIds: cases.map(({ id }) => id) }),
            ...((missingTdd || executeTdd) && {
              tdd: {
                criterionId: "AC-1",
                testId: "accounting.rounds-totals",
                expectedRedAssertion: "expected-regular-content",
                testFiles: ["test.mjs", "reporter.mjs"],
              },
            }),
            args: executeTdd
              ? ["--test", "--test-reporter=./reporter.mjs", "test.mjs"]
              : [
                  "-e",
                  malformed
                    ? "console.log('bad report')"
                    : `console.log(JSON.stringify(${JSON.stringify(cases ? { cases } : { passed: true, findings: [] })}))`,
                ],
          },
          {
            id: "protected-paths",
            kind: "path",
            enforcement: scenario === "warn" ? "warn" : "block",
            forbiddenPaths: ["protected.txt"],
          },
        ],
        waived ? 2 : undefined,
      );
      f.tick(Date.now() - f.clock().getTime());
      const repo = join(f.directory, "repo");
      mkdirSync(repo);
      const git = (...args: string[]) =>
        execFileSync(
          "git",
          [
            "-c",
            "user.name=Fixture",
            "-c",
            "user.email=fixture@example.invalid",
            "-c",
            "commit.gpgsign=false",
            ...args,
          ],
          { cwd: repo, stdio: ["ignore", "pipe", "pipe"] },
        )
          .toString()
          .trim();
      git("init", "-q");
      const file = protectedChange ? "protected.txt" : "regular.txt";
      writeFileSync(join(repo, file), "base\n");
      if (executeTdd) {
        writeFileSync(join(repo, ".gitattributes"), "*.mjs text eol=lf\n");
        writeFileSync(
          join(repo, "reporter.mjs"),
          `
export default async function* (events) {
  const cases = [];
  for await (const { type, data } of events) {
    if (data.name !== "accounting.rounds-totals") continue;
    if (type === "test:pass") cases.push({ id: data.name, outcome: "passed" });
    if (type === "test:fail") {
      const cause = data.details.error.cause;
      const assertionFailed = cause?.code === "ERR_ASSERTION";
      cases.push({
        id: data.name, outcome: "failed", failure: assertionFailed ? "assertion" : "runner",
        ...(assertionFailed && { assertionId: cause.message.split("\\n")[0] })
      });
    }
  }
  yield JSON.stringify({ cases });
}`,
        );
      }
      git("add", ".");
      git("commit", "-qm", "base");
      const baseCommit = git("rev-parse", "HEAD");
      const red = join(f.directory, "red");
      const green = join(f.directory, "green");
      if (executeTdd) {
        writeFileSync(
          join(repo, "test.mjs"),
          `
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
test("accounting.rounds-totals", () => assert.equal(readFileSync("regular.txt", "utf8").trim(), "changed", "expected-regular-content"));
`,
        );
        git("add", "test.mjs");
        git("commit", "-qm", "red");
        git("worktree", "add", "--detach", red, "HEAD");
      }
      writeFileSync(join(repo, file), "changed\n");
      git("commit", "-qam", "change");
      if (executeTdd) git("worktree", "add", "--detach", green, "HEAD");
      const run = f.runtime.start(dev, f.begin);
      const waiting = f.proposal();
      const executable = f.ticket();
      f.runtime.answer(review, f.gate(waiting, "approve", executable));
      const effect = f.lease("execute-approved-revision");
      const awaiting = f.complete(effect);
      assert.equal(awaiting.step, "verify");

      const identity = createLocalProjectAuthority(f.db);
      identity.createActor({ id: `${projectId}:owner`, kind: "human" });
      identity.grantRole(`${projectId}:owner`, projectId, "project_admin");
      const credential = join(f.directory, "local-verifier-session.json");
      provisionLocalSession(f.db, projectId, credential);
      const input = join(f.directory, "verify.json");
      const invoke = (command: string, ...args: string[]) =>
        spawnSync(
          process.execPath,
          [
            scriptPath(new URL("../../../sdd/cli.mjs", import.meta.url)),
            command,
            "--run",
            run.id,
            "--credential-file",
            credential,
            "--json",
            ...args,
          ],
          {
            cwd: f.directory,
            env: { ...process.env, SDD_DB: f.path },
            encoding: "utf8",
          },
        );
      const waiverInput = join(f.directory, "waiver.json");
      const expiresAt = new Date(Date.now() + 60 * 60_000).toISOString();
      let waiver: { id: string } | undefined;
      if (waived) {
        const invariant = f.runtime.inspectContext(review, projectId, run.id)?.invariantMatrix?.[0]?.invariant;
        assert.ok(invariant);
        assert.equal(identity.authorize(review, projectId, "invariant.waive"), undefined);
        const decision = {
          requestId: "approved-exception",
          invariant,
          repository: "main",
          baseCommit,
          rationale: "Pilot exception approved for the exact implementation",
          expiresAt,
        };
        writeFileSync(
          waiverInput,
          JSON.stringify({
            ...decision,
            expiresAt: new Date(Date.now() - 1000).toISOString(),
          }),
        );
        const expired = invoke("waive-invariant", "--input", waiverInput);
        assert.equal(expired.status, 2);
        assert.match(JSON.parse(expired.stdout).error.message, /expiry/);
        writeFileSync(waiverInput, JSON.stringify(decision));
        const approval = invoke("waive-invariant", "--input", waiverInput);
        assert.equal(approval.status, 0, approval.stdout || approval.stderr);
        waiver = JSON.parse(approval.stdout);
      }
      writeFileSync(
        input,
        JSON.stringify({
          repository: "main",
          baseCommit,
          programs: { node: process.execPath },
          ...(executeTdd && { tddSnapshots: { "accounting-tests": { baseCommit, red, green } } }),
        }),
      );
      const invocation = invoke("verify", "--input", input);
      assert.equal(invocation.status, 0, invocation.stderr);
      const next = JSON.parse(invocation.stdout);
      assert.equal(next.step, blocked ? "discover" : inconclusive ? "blocked" : "review-delivery");
      if (inconclusive) assert.equal(next.state, "held");
      const completion = f.runtime
        .inspect(review, run.id)
        .events.find(({ type, ordinal }) => type === "step.completed" && ordinal === awaiting.ordinal + 1);
      const evidenceId = completion?.payload.verificationEvidence;
      assert.equal(typeof evidenceId, "string");
      const artifacts = createArtifacts(f.db, createArtifactBlobs(join(f.directory, "sdd-artifacts")));
      const receipt = artifacts.inspectRunEvidence(projectId, run.id, next.ordinal, evidenceId as string);
      assert.equal(receipt.trust, "trusted_executor");
      assert.equal(receipt.result, blocked ? "failed" : inconclusive ? "inconclusive" : "passed");
      assert.equal(receipt.binding.baseCommit, baseCommit);
      assert.equal(receipt.binding.commit, git("rev-parse", "HEAD"));
      assert.deepEqual(receipt.binding.executable, executable);
      assert.deepEqual(receipt.binding.contextBundle, effect.effect?.bundle);
      assert.equal(receipt.checks?.[0].rules[0]?.id, waived ? undefined : "accounting-rule");
      assert.deepEqual(receipt.checks?.[0].cases, cases);
      assert.equal(receipt.checks?.[1].findingCount, protectedChange ? 1 : 0);
      assert.equal(receipt.invariantChecks?.[0]?.result, waived ? undefined : inconclusive ? "inconclusive" : "passed");
      const report = JSON.parse(Buffer.from(artifacts.read(review, projectId, receipt.artifact).bytes).toString());
      assert.equal(report.evidenceId, evidenceId);
      assert.deepEqual(report.checks[0].cases, cases);
      assert.deepEqual(
        report.tddCycles?.[0]?.runs.map(
          (entry: { report: { cases: { outcome: string }[] } }) => entry.report.cases[0].outcome,
        ),
        executeTdd ? ["failed", "passed", "passed"] : undefined,
      );
      if (executeTdd) assert.equal(report.tddCycles[0].runs[0].report.cases[0].assertionId, "expected-regular-content");
      assert.equal(report.checks[1].findings[0]?.path, protectedChange ? file : undefined);
      if (waived) {
        assert.equal(receipt.compliance?.[0].state, "waived");
        assert.equal(receipt.compliance?.[0].waiver?.id, waiver?.id);
        assert.equal(JSON.parse(invoke("waive-invariant", "--input", waiverInput).stdout).id, waiver?.id);
        const history = invoke("waiver-history");
        assert.equal(history.status, 0, history.stderr);
        assert.equal(JSON.parse(history.stdout).waivers.length, 1);
        const store = createInvariantWaivers(f.db);
        assert.deepEqual(
          store.active(
            projectId,
            run.id,
            {
              ...receipt,
              binding: { ...receipt.binding, diffHash: "f".repeat(64) },
            },
            new Date(),
          ),
          [],
        );
        f.tick(Date.now() - f.clock().getTime());
        f.runtime.answer(review, f.gate(next, "approve", executable));
        assert.equal(f.runtime.previewEffect(admin, projectId, run.id)?.decision.outcome, "allow");
        f.tick(Date.parse(expiresAt) - f.clock().getTime());
        assert.equal(f.runtime.previewEffect(admin, projectId, run.id)?.decision.outcome, "deny");
        assert.equal(f.runtime.claim(f.runner, projectId), undefined);
        assert.equal(f.runtime.inspect(review, run.id).run.state, "held");
      }
    });
  }
});

test("ticket-to-delivery runs through exact contextual approval and invariant verification across restart", (t) => {
  const f = fixture(t, false, true);
  const inbox = () => f.runtime.reviewInbox(review, projectId);
  const stage = () => inbox().runs[0].stage;
  assert.deepEqual(
    inbox().unstarted.map(({ ref }) => ref),
    [f.begin.workItem],
  );
  const initial = f.runtime.start(dev, f.begin);
  assert.equal(stage(), "inbox");
  assert.deepEqual(inbox().unstarted, []);
  assert.equal(f.runtime.start(dev, f.begin).id, initial.id);
  assert.throws(() => f.runtime.start(dev, { ...f.begin, workflowId: "other" }), /different input/);
  const waiting = f.proposal();
  assert.equal(waiting.state, "waiting_human");
  assert.equal(stage(), "needs_approval");
  assert.equal(f.runtime.claim(f.runner, projectId), undefined);
  assert.throws(() => f.runtime.answer(dev, f.gate(waiting, "approve")), /authorized/);
  assert.throws(() => f.runtime.answer(review, f.gate(waiting, "approve")), /ExecutableTicket/);

  f.restart();
  assert.equal(f.runtime.inspect(review, initial.id).run.step, "approve");
  const executable = f.ticket();
  const answer = f.gate(waiting, "approve", executable);
  const next = f.runtime.answer(review, answer);
  assert.equal(stage(), "ready");
  assert.deepEqual(f.runtime.answer(review, answer), next);
  const preview = f.runtime.previewEffect(admin, projectId, initial.id);
  assert.equal(preview?.decision.outcome, "allow");
  assert.deepEqual(preview?.approval, executable);
  assert.throws(() => f.runtime.previewEffect(dev, projectId, initial.id), /not authorized/);
  const effect = f.lease("execute-approved-revision");
  assert.equal(stage(), "executing");
  assert.deepEqual(effect.effect?.executable, executable);
  assert.deepEqual(f.runtime.authorizeEffect(f.runner, initial.id, effect.leaseId, "workspace-execute"), effect.effect);
  assert.throws(
    () => f.runtime.authorizeEffect(f.runner, initial.id, effect.leaseId, "git-delivery"),
    /does not grant/,
  );
  const policyEvents = f.runtime.policyAudit(admin, projectId, initial.id).decisions;
  assert.throws(() => f.runtime.policyAudit(dev, projectId, initial.id), /not authorized/);
  assert.deepEqual(f.runtime.policyAudit(admin, projectId, initial.id, policyEvents.at(-1)?.sequence).decisions, []);
  assert.deepEqual(
    policyEvents.map(({ phase, outcome, reason }) => [phase, outcome, reason]),
    [
      ["queue", "allow", "capability_granted"],
      ["dispatch", "allow", "capability_granted"],
      ["dispatch", "deny", "step_capability_mismatch"],
    ],
  );
  assert.deepEqual(policyEvents[1].context, effect.effect?.bundle);
  assert.deepEqual(policyEvents[1].configuration, effect.run.configuration);
  const afterEffect = f.complete(effect);
  assert.equal(stage(), "review_delivery");
  f.restart();
  assert.equal(f.complete(effect).version, afterEffect.version);
  const verification = f.lease("verify-workspace");
  assert.throws(() => f.complete(verification), /requires a stored trusted receipt/);
  assert.throws(
    () =>
      f.complete(verification, {
        kind: "success",
        verificationEvidence: "missing",
      }),
    /receipt for the active verification lease/,
  );
  assert.ok(effect.effect);
  const artifacts = f.artifacts();
  const report = artifacts.publish(
    f.runner,
    projectId,
    {
      id: "verification-report",
      kind: "test_report",
      mediaType: "text/plain",
      runId: verification.run.id,
      step: verification.run.ordinal,
    },
    Buffer.from("tests passed"),
  );
  const missingInvariant = artifacts.recordEvidence(f.runner, projectId, {
    id: "verification-receipt-incomplete",
    artifact: report.ref,
    result: "passed",
    trust: "trusted_executor",
    method: "test-suite",
    binding: {
      repository: "main",
      commit: "a".repeat(40),
      baseCommit: "b".repeat(40),
      diffHash: "c".repeat(64),
      contextBundle: effect.effect.bundle,
      environment: "local",
    },
  });
  const context = f.runtime.inspectContext(review, projectId, initial.id);
  const invariant = context?.invariantMatrix?.[0]?.invariant;
  assert.ok(invariant);
  assert.equal(
    artifacts.verificationResult(
      projectId,
      initial.id,
      verification.run.ordinal,
      missingInvariant.id,
      f.runner,
      verification.leaseId,
    ),
    "failed",
  );
  const receipt = artifacts.recordEvidence(f.runner, projectId, {
    id: "verification-receipt",
    artifact: report.ref,
    result: "passed",
    trust: "trusted_executor",
    method: "test-suite",
    binding: missingInvariant.binding,
    invariantChecks: [{ invariant, method: "accounting-tests", result: "passed" }],
  });
  assert.equal(
    artifacts.inspectRunEvidence(projectId, verification.run.id, verification.run.ordinal, receipt.id).trust,
    "trusted_executor",
  );
  assert.throws(
    () => artifacts.inspectRunEvidence(projectId, verification.run.id, verification.run.ordinal - 1, receipt.id),
    /unavailable/,
  );
  f.restart();
  const ready = f.complete(verification, {
    kind: "success",
    verificationEvidence: receipt.id,
  });
  assert.ok(
    f.runtime.inspect(dev, initial.id).events.some((event) => event.payload.verificationEvidence === receipt.id),
  );
  f.runtime.answer(review, f.gate(ready, "approve", executable));
  const delivery = f.lease("deliver-approved-work");
  assert.equal(
    delivery.effect && "verificationEvidence" in delivery.effect ? delivery.effect.verificationEvidence : undefined,
    receipt.id,
  );
  const noPathProof = join(f.directory, "unchecked-delivery.sqlite");
  f.db.prepare("VACUUM INTO ?").run(noPathProof);
  const isolated = new DatabaseSync(noPathProof);
  try {
    const verifier = createArtifacts(isolated, createArtifactBlobs(join(f.directory, "runtime-artifacts")), f.clock);
    const workflow = createWorkflowRuns(isolated, f.clock, verifier);
    const denied = workflow.complete(f.runner, {
      runId: initial.id,
      leaseId: delivery.leaseId,
      requestId: "completion-without-path-check",
      result: { kind: "success" },
    });
    assert.equal(denied.state, "held");
    assert.equal(
      workflow.policyAudit(admin, projectId, initial.id).decisions.at(-1)?.reason,
      "delivery_path_check_missing",
    );
  } finally {
    isolated.close();
  }
  assert.throws(
    () =>
      f.runtime.authorizeEffect(f.runner, initial.id, delivery.leaseId, "git-delivery", {
        changedPaths: [".sdd/project.yaml"],
      }),
    /protected_configuration/,
  );
  assert.equal(
    f.runtime.authorizeEffect(f.runner, initial.id, delivery.leaseId, "git-delivery", {
      changedPaths: ["src/index.ts"],
    }).verificationEvidence,
    receipt.id,
  );
  const blobPath = join(f.directory, "runtime-artifacts", report.ref.contentHash);
  writeFileSync(blobPath, "tampered");
  assert.throws(() => f.runtime.authorizeEffect(f.runner, delivery.run.id, delivery.leaseId, "git-delivery"), /stale/);
  writeFileSync(blobPath, "tests passed");
  assert.ok(f.runtime.authorizeEffect(f.runner, delivery.run.id, delivery.leaseId, "git-delivery"));
  assert.notEqual(delivery.effect?.idempotencyKey, effect.effect?.idempotencyKey);
  const done = f.complete(delivery);
  assert.equal(done.state, "succeeded");
  assert.equal(stage(), "done");
  assert.deepEqual(done.configuration, f.bundle.ref);
  assert.equal(f.runtime.claim(f.runner, projectId), undefined);
  const { events } = f.runtime.inspect(dev, initial.id);
  assert.deepEqual(
    events.map(({ version }) => version),
    Array.from({ length: done.version }, (_, i) => i + 1),
  );
  assert.equal(events.filter(({ type }) => type === "approval.approve").length, 2);
});

test("expired leases recover with backoff and an interrupted audit leaves state and lease intact", (t) => {
  const f = fixture(t, true);
  const run = f.runtime.start(dev, f.begin);
  const first = f.lease("parse-intent");
  assert.throws(() => f.runtime.claim(f.runner, "other-project"), /project-scoped/);
  f.restart();
  assert.equal(f.runtime.claim(f.runner, projectId), undefined);
  f.tick(100);
  assert.throws(() => f.complete(first), /expired/);
  assert.equal(f.runtime.claim(f.runner, projectId), undefined);
  assert.equal(f.runtime.inspect(dev, run.id).run.state, "queued");
  f.tick(50);
  const second = f.lease("parse-intent");
  assert.equal(second.run.attempt, 2);
  assert.notEqual(second.leaseId, first.leaseId);
  assert.throws(() => f.complete(first), /unavailable/);

  f.db.exec(`
    CREATE TRIGGER interrupt_event BEFORE INSERT ON sdd_workflow_events
    WHEN NEW.type = 'step.completed'
    BEGIN SELECT RAISE(FAIL, 'workflow audit interrupted'); END;
  `);
  assert.throws(() => f.complete(second), /audit interrupted/);
  assert.deepEqual(f.runtime.inspect(dev, run.id).run, second.run);
  f.db.exec("DROP TRIGGER interrupt_event");
  const next = f.complete(second);
  assert.equal(next.step, "discover");
  const stopped = f.runtime.cancel(dev, {
    runId: next.id,
    step: next.ordinal,
    version: next.version,
  });
  assert.equal(stopped.state, "cancelled");
  assert.equal(f.runtime.claim(f.runner, projectId), undefined);
});

test("an expired effect is held and a changed Work Item invalidates dispatch", (t) => {
  const f = fixture(t);
  const initial = f.runtime.start(dev, f.begin);
  const waiting = f.proposal();
  const executable = f.ticket();
  f.runtime.answer(review, f.gate(waiting, "approve", executable));
  const effect = f.lease("execute-approved-revision");
  createKnowledgeEntityStore(f.db).revise(projectId, initial.workItem, {
    name: "Changed since approval",
  });
  assert.throws(() => f.runtime.authorizeEffect(f.runner, initial.id, effect.leaseId, "workspace-execute"), /stale/);
  f.tick(300_001);
  f.restart();
  assert.equal(f.runtime.claim(f.runner, projectId), undefined);
  const held = f.runtime.inspect(dev, initial.id).run;
  assert.equal(held.state, "held");
  assert.equal(held.attempt, 1);
  const ownerNotifications = f.runtime.workflowNotificationPage(dev, projectId);
  assert.equal(ownerNotifications.unread, 1);
  assert.equal(ownerNotifications.notifications[0].kind, "held");
  assert.equal(ownerNotifications.notifications[0].runId, initial.id);
  assert.equal(f.runtime.workflowNotificationPage(admin, projectId).unread, 1);
  assert.equal(f.runtime.workflowNotificationPage(review, projectId).unread, 0);
});

test("failed workflow notifications are durable and independent of delivery acknowledgement", (t) => {
  const f = fixture(t);
  const initial = f.runtime.start(dev, f.begin);
  const failed = f.complete(f.lease("parse-intent"), { kind: "failure", code: "executor_failed" });
  assert.equal(failed.state, "failed");
  const { notifications } = f.runtime.workflowNotificationPage(admin, projectId);
  assert.equal(notifications[0].kind, "failed");
  assert.equal(notifications[0].eventSequence, f.runtime.inspect(dev, initial.id).events.at(-1)?.sequence);
  const key = { runId: initial.id, eventSequence: notifications[0].eventSequence, kind: notifications[0].kind };
  const receipt = f.runtime.acknowledgeWorkflowNotification(admin, projectId, key);
  f.restart();
  assert.deepEqual(f.runtime.acknowledgeWorkflowNotification(admin, projectId, key), receipt);
  assert.equal(f.runtime.workflowNotificationPage(admin, projectId).unread, 0);
  assert.equal(f.runtime.workflowNotificationPage(dev, projectId).unread, 1);
  assert.deepEqual(f.runtime.inspect(dev, initial.id).run, failed);
  assert.throws(() => f.runtime.acknowledgeWorkflowNotification(review, projectId, key), /unavailable/);
});

test("the worker executes registered actions outside its transaction and persists the result", async (t) => {
  const f = fixture(t);
  const initial = f.runtime.start(dev, f.begin);
  let invoked = 0;
  const { runNextWorkflowStep } = await import("../../../sdd/application/workflow-worker.ts");
  const updated = await runNextWorkflowStep(
    {
      claim: () => f.runtime.claim(f.runner, projectId),
      authorizeEffect: (work, capability) => f.runtime.authorizeEffect(f.runner, work.run.id, work.leaseId, capability),
      complete: (command) => f.runtime.complete(f.runner, command),
    },
    new Map([
      [
        "parse-intent",
        {
          mode: "automatic",
          execute(work) {
            // inspect opens a read transaction, which would fail if dispatch
            // still held its write transaction on the same connection.
            assert.equal(f.runtime.inspect(dev, work.run.id).run.state, "running");
            invoked++;
            return { kind: "success" };
          },
        },
      ],
    ]),
    { now: () => Date.parse("2026-12-14T00:00:00Z") },
  );
  assert.equal(invoked, 1);
  assert.equal(updated?.id, initial.id);
  assert.equal(updated?.step, "discover");
});

test("a running workflow keeps its pinned definition after activation changes", (t) => {
  const f = fixture(t);
  const run = f.runtime.start(dev, f.begin);
  const manifest = { ...f.bundle.manifest, revision: 2 };
  const definition = structuredClone(f.bundle.workflows[0].definition);
  definition.revision = 2;
  definition.steps[0].action = "new-entry-action";
  const latest = compileProjectConfig(manifest, new Map([[manifest.workflows[0].file, definition]])).bundle;
  assert.ok(latest);
  const configurations = createProjectConfigStore(f.db);
  configurations.stage(admin, latest);
  configurations.activate(admin, latest.ref, f.bundle.ref);

  f.restart();
  f.complete(f.lease("parse-intent"));
  const blocked = f.complete(f.lease("discover-context"), {
    kind: "success",
    discovery: createContextDiscovery(f.db).compile(projectId, run.workItem, run.configuration),
  });
  assert.equal(blocked.state, "held");
  assert.equal(blocked.step, "blocked");
  assert.deepEqual(blocked.configuration, f.bundle.ref);
  assert.deepEqual(blocked.workflow, f.bundle.workflows[0].ref);
});

test("evidence requires the current verifier, exact inputs, and intact bytes after restore", async (t) => {
  const f = fixture(t);
  f.runtime.start(dev, f.begin);
  const waiting = f.proposal();
  const executable = f.ticket();
  f.runtime.answer(review, f.gate(waiting, "approve", executable));
  const execution = f.lease("execute-approved-revision");
  f.complete(execution);
  const verification = f.lease("verify-workspace");
  assert.ok(execution.effect);
  const original = join(f.directory, "artifacts");
  const store = createArtifacts(f.db, createArtifactBlobs(original), f.clock);
  const bytes = Buffer.from("verification completed");
  const request = {
    id: "report-1",
    kind: "test_report",
    mediaType: "text/plain",
    runId: verification.run.id,
    step: verification.run.ordinal,
  } as const;
  const artifact = store.publish(f.runner, projectId, request, bytes);
  assert.deepEqual(store.publish(f.runner, projectId, request, bytes), artifact);
  assert.throws(() => store.publish(f.runner, projectId, request, Buffer.from("replacement")), /different content/);
  const binding = {
    repository: "main",
    commit: "b".repeat(40),
    baseCommit: "a".repeat(40),
    diffHash: "c".repeat(64),
    contextBundle: execution.effect.bundle,
    environment: "local-tests",
  };
  const input = {
    id: "verified-1",
    artifact: artifact.ref,
    binding,
    trust: "trusted_executor",
    result: "passed",
    method: "test-suite",
  } as const;
  const identity = createLocalProjectAuthority(f.db);
  identity.createActor({ id: "agent-reporter", kind: "agent" });
  const machine = createMachineCredentials(f.db);
  const { token } = machine.issue({
    actorId: "agent-reporter",
    projectId,
    actions: ["proposal.prepare"],
    expiresAt: "2100-01-01T00:00:00Z",
  });
  const agent = machine.authenticate(token, projectId, "proposal.prepare");
  assert.ok(agent);
  assert.throws(() => store.recordEvidence(agent, projectId, input), /credentialed verifier/);
  const item = store.recordEvidence(f.runner, projectId, input);
  assert.deepEqual(item.workflow, f.bundle.workflows[0].ref);
  const expected = {
    id: item.id,
    binding,
    workflow: item.workflow,
    configuration: item.configuration,
  };
  assert.throws(
    () =>
      store.verifyEvidence(review, projectId, {
        ...expected,
        binding: { ...binding, commit: "d".repeat(40) },
      }),
    /does not match/,
  );
  assert.throws(() => store.read(review, "other-project", artifact.ref), /unauthorized/);

  const restoredPath = join(f.directory, "restored.sqlite");
  const restoredBlobs = join(f.directory, "restored-blobs");
  await backup(f.db, restoredPath);
  cpSync(original, restoredBlobs, { recursive: true });
  const restored = new DatabaseSync(restoredPath);
  try {
    const replica = createArtifacts(restored, createArtifactBlobs(restoredBlobs));
    assert.deepEqual(replica.read(review, projectId, artifact.ref).bytes, bytes);
    assert.deepEqual(replica.verifyEvidence(review, projectId, expected), item);
    writeFileSync(join(restoredBlobs, artifact.ref.contentHash), "tampered");
    assert.throws(() => replica.verifyEvidence(review, projectId, expected), /hash does not match/);
  } finally {
    restored.close();
  }
});

test("stdio MCP scopes the catalog and delegates one automatic checkpoint", async (t) => {
  const { Client } = await import("@modelcontextprotocol/sdk/client/index.js");
  const { StdioClientTransport } = await import("@modelcontextprotocol/sdk/client/stdio.js");
  const { fileURLToPath } = await import("node:url");
  const clients: InstanceType<typeof Client>[] = [];
  t.after(async () => {
    await Promise.all(clients.map((client) => client.close()));
  });
  const f = fixture(t);
  f.tick(Date.now() - f.clock().getTime());
  const run = f.runtime.start(dev, f.begin);
  const credentials = createMachineCredentials(f.db);
  const issued = credentials.issue({
    actorId: f.runner.id,
    projectId,
    actions: ["project.read", "workflow.execute"],
    expiresAt: "2100-01-01T00:00:00Z",
  });
  const delegated = credentials.authenticate(issued.token, projectId, "workflow.execute");
  assert.ok(delegated);
  const lease = f.runtime.claim(delegated, projectId);
  assert.ok(lease);
  const entry = fileURLToPath(new URL("../../../sdd/mcp.mjs", import.meta.url));

  async function connect(leaseId?: string) {
    const client = new Client({ name: "fixture", version: "1" });
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [entry, "--db", f.path, "--project", projectId, "--run", run.id, ...(leaseId ? ["--lease", leaseId] : [])],
      env: { SDD_MCP_TOKEN: issued.token },
      stderr: "pipe",
    });
    clients.push(client);
    await client.connect(transport);
    return client;
  }
  const reader = await connect();
  assert.deepEqual((await reader.listTools()).tools.map(({ name }) => name).sort(), [
    "workflow_current",
    "workflow_status",
  ]);
  const worker = await connect(lease.leaseId);
  assert.deepEqual((await worker.listTools()).tools.map(({ name }) => name).sort(), [
    "workflow_current",
    "workflow_status",
    "workflow_submit",
  ]);
  const scoped = await worker.callTool({
    name: "workflow_status",
    arguments: { projectId: "other" },
  });
  assert.equal(scoped.isError, true);
  const submit = {
    name: "workflow_submit",
    arguments: { requestId: "stable", outputs: {} },
  };
  assert.ok(!(await worker.callTool(submit)).isError);
  assert.ok(!(await worker.callTool(submit)).isError);
  assert.equal(f.runtime.inspect(dev, run.id).run.step, "discover");
  assert.equal(
    (
      await worker.callTool({
        name: "workflow_submit",
        arguments: { requestId: "other", outputs: {} },
      })
    ).isError,
    true,
  );
  credentials.revoke(issued.id, projectId);
  assert.equal((await worker.callTool({ name: "workflow_status", arguments: {} })).isError, true);
  const audited = f.db
    .prepare("SELECT status, detail FROM workspace_audit_events WHERE action = 'sdd.mcp.workflow_submit' ORDER BY id")
    .all();
  assert.deepEqual(
    audited.map(({ status }) => status),
    ["requested", "succeeded", "requested", "succeeded", "requested", "rejected"],
  );
  assert.ok(!JSON.stringify(audited).includes(issued.token));
});

test(
  "Streamable HTTP MCP binds to loopback and rechecks credentials for stateless requests",
  { timeout: 15_000 },
  async (t) => {
    const { spawn } = await import("node:child_process");
    const { once } = await import("node:events");
    const { fileURLToPath } = await import("node:url");
    const { Client } = await import("@modelcontextprotocol/sdk/client/index.js");
    const { StreamableHTTPClientTransport } = await import("@modelcontextprotocol/sdk/client/streamableHttp.js");
    const client = new Client({ name: "fixture-http", version: "1" });
    let stopServer: (() => Promise<void>) | undefined;
    t.after(async () => {
      try {
        await client.close();
      } finally {
        await stopServer?.();
      }
    });
    const f = fixture(t);
    f.tick(Date.now() - f.clock().getTime());
    const run = f.runtime.start(dev, f.begin);
    const credentials = createMachineCredentials(f.db);
    const issued = credentials.issue({
      actorId: f.runner.id,
      projectId,
      actions: ["project.read", "workflow.execute"],
      expiresAt: "2100-01-01T00:00:00Z",
    });
    const actor = credentials.authenticate(issued.token, projectId, "workflow.execute");
    assert.ok(actor);
    const lease = f.runtime.claim(actor, projectId);
    assert.ok(lease);
    const entry = fileURLToPath(new URL("../../../sdd/mcp.mjs", import.meta.url));
    const child = spawn(
      process.execPath,
      [entry, "--db", f.path, "--project", projectId, "--run", run.id, "--lease", lease.leaseId, "--http-port", "0"],
      {
        env: { ...process.env, SDD_MCP_TOKEN: issued.token },
        stdio: ["ignore", "ignore", "pipe"],
      },
    );
    const closed = once(child, "close");
    stopServer = async () => {
      child.kill();
      await closed;
    };
    const endpoint = await new Promise<URL>((resolve, reject) => {
      let output = "";
      child.stderr.on("data", (chunk) => {
        output += chunk;
        const address = output.match(/SDD MCP listening at (http:\/\/127\.0\.0\.1:\d+\/mcp)/);
        if (address) resolve(new URL(address[1]));
      });
      child.once("error", reject);
      child.once("close", () => reject(new Error(output)));
      t.signal.addEventListener("abort", () => reject(t.signal.reason), {
        once: true,
      });
    });

    const headers = { Authorization: `Bearer ${issued.token}` };
    assert.equal((await fetch(endpoint, { method: "POST" })).status, 401);
    assert.equal(
      (
        await fetch(endpoint, {
          method: "POST",
          headers: {
            ...headers,
            Origin: "https://elsewhere.invalid",
          },
        })
      ).status,
      403,
    );
    assert.equal(
      (
        await fetch(endpoint, {
          method: "POST",
          headers: {
            ...headers,
            "Content-Type": "application/json",
          },
          body: JSON.stringify("x".repeat(129 * 1024)),
        })
      ).status,
      413,
    );

    await client.connect(new StreamableHTTPClientTransport(endpoint, { requestInit: { headers } }));
    assert.deepEqual((await client.listTools()).tools.map(({ name }) => name).sort(), [
      "workflow_current",
      "workflow_status",
      "workflow_submit",
    ]);
    const request = {
      name: "workflow_submit",
      arguments: { requestId: "http-retry", outputs: {} },
    };
    const first = await client.callTool(request);
    const retry = await client.callTool(request);
    assert.equal(first.isError, undefined);
    assert.deepEqual(retry.content, first.content);
    assert.equal(f.runtime.inspect(dev, run.id).run.step, "discover");
    credentials.revoke(issued.id, projectId);
    assert.equal((await fetch(endpoint, { method: "POST", headers })).status, 401);
  },
);

test("the local worker discovers an indirect invariant from pinned project data", async (t) => {
  const { createLocalWorkflowWorker } = await import("../../../sdd/persistence/local-workflow-worker.ts");
  const { createContextDiscovery } = await import("../../../sdd/persistence/context-discovery.ts");
  const { createKnowledgeAssertionStore } = await import("../../../sdd/persistence/knowledge-assertions.ts");
  const { createKnowledgeProvenanceStore } = await import("../../../sdd/persistence/knowledge-provenance.ts");
  const f = fixture(t);
  f.tick(Date.now() - f.clock().getTime());
  const run = f.runtime.start(dev, f.begin);
  const entities = createKnowledgeEntityStore(f.db);
  const module = entities.create(projectId, {
    id: "module",
    schemaVersion: 0,
    kind: "module",
    name: "Module",
  });
  const invariant = entities.create(projectId, {
    id: "invariant",
    schemaVersion: 0,
    kind: "invariant",
    name: "Invariant",
  });
  const provenance = createKnowledgeProvenanceStore(f.db);
  const source = provenance.addSnapshot(projectId, {
    schemaVersion: 0,
    ref: { id: "source", revision: 1, contentHash: "d".repeat(64) },
    origin: "repository",
    locator: "repo:policy.md",
    fetchedAt: f.clock().toISOString(),
    permissionScope: [],
  });
  const assertions = createKnowledgeAssertionStore(f.db);
  const values = {
    schemaVersion: 0,
    truthDomain: "intent",
    epistemicStatus: "confirmed",
    lifecycle: "active",
    freshness: "current",
    scope: [],
    origin: "explicit",
    provenance: [{ snapshot: source.ref, locator: "policy.md" }],
  } as const;
  const input = { ...values, scope: [], provenance: [...values.provenance] };
  const reviewer = { id: review, kind: "human" } as const;
  const first = assertions.saveRelationship(projectId, reviewer, "touch", {
    ...input,
    subject: run.workItem,
    object: module.ref,
    predicate: "touches",
  });
  const required = assertions.saveRelationship(projectId, reviewer, "constraint", {
    ...input,
    subject: module.ref,
    object: invariant.ref,
    predicate: "constrained_by",
  });

  const worker = createLocalWorkflowWorker(
    f.db,
    f.directory,
    projectId,
    f.runner,
    f.artifacts(),
    new Map([["parse-intent", { mode: "automatic", execute: () => ({ kind: "success" }) }]]),
  );
  assert.equal((await worker())?.step, "discover");
  assert.equal((await worker())?.step, "proposal");
  const row = f.db.prepare("SELECT bundle FROM sdd_workflow_context_sessions WHERE run_id = ?").get(run.id);
  assert.ok(row);
  const bundle = JSON.parse(String(row.bundle));
  assert.deepEqual(bundle.configuration, run.configuration);
  assert.deepEqual(bundle.mandatory[0].relationshipPath, [first.ref, required.ref]);
  assert.equal(bundle.mandatory[0].selectionReason, "constraint");
  assert.deepEqual(bundle.mandatory[0].citations, input.provenance);
  assert.deepEqual(bundle.missing, []);

  f.tick(Date.now() - f.clock().getTime() + 20);
  const waiting = f.complete(f.lease("write-proposal"));
  f.runtime.answer(review, f.gate(waiting, "approve", f.ticket()));
  const newConstraint = entities.create(projectId, {
    id: "another-invariant",
    schemaVersion: 0,
    kind: "invariant",
    name: "New invariant",
  });
  assertions.saveRelationship(projectId, reviewer, "new-constraint", {
    ...input,
    subject: run.workItem,
    object: newConstraint.ref,
    predicate: "constrained_by",
  });
  assert.equal(f.runtime.claim(f.runner, projectId), undefined);
  assert.equal(f.runtime.inspect(dev, run.id).run.state, "held");

  const revised = entities.revise(projectId, invariant.ref, {
    name: "Revised invariant",
  });
  assert.ok(revised);
  const stale = createContextDiscovery(f.db).compile(projectId, run.workItem, run.configuration);
  assert.ok(!stale.mandatory.some(({ ref }) => ref.id === required.ref.id));
  assert.ok(stale.missing.some((message) => message.includes("Required project context")));
});

test("the discovery worker pins refuting evidence and rechecks it after authorized clarification", async (t) => {
  const { createKnowledgeAssertionStore } = await import("../../../sdd/persistence/knowledge-assertions.ts");
  const { createKnowledgeProvenanceStore } = await import("../../../sdd/persistence/knowledge-provenance.ts");
  const { createLocalWorkflowWorker } = await import("../../../sdd/persistence/local-workflow-worker.ts");
  const f = fixture(t);
  f.tick(Date.now() - f.clock().getTime());
  const run = f.runtime.start(dev, f.begin);
  const sources = createKnowledgeProvenanceStore(f.db);
  const source = sources.addSnapshot(projectId, {
    schemaVersion: 0,
    ref: { id: "rules", revision: 1, contentHash: "a".repeat(64) },
    origin: "document",
    locator: "policy:account-reconciliation",
    permissionScope: [],
    fetchedAt: f.clock().toISOString(),
  });
  const citation = { snapshot: source.ref, locator: "policy#reconciliation" };
  const assertions = createKnowledgeAssertionStore(f.db);
  const claim = assertions.saveClaim(projectId, { id: review, kind: "human" }, "reconciliation-expectation", {
    schemaVersion: 0,
    subject: run.workItem,
    statement: "All accounts have been reconciled",
    truthDomain: "implementation",
    epistemicStatus: "confirmed",
    lifecycle: "active",
    freshness: "current",
    scope: [],
    provenance: [citation],
  });
  const evidence = sources.linkEvidence(projectId, {
    schemaVersion: 0,
    ref: {
      id: "failed-verification",
      revision: 1,
      contentHash: "b".repeat(64),
    },
    claim: claim.ref,
    relation: "refutes",
    provenance: { snapshot: source.ref, locator: "policy#failed-check" },
    observedAt: f.clock().toISOString(),
    freshness: "current",
  });
  const worker = createLocalWorkflowWorker(
    f.db,
    f.directory,
    projectId,
    f.runner,
    f.artifacts(),
    new Map([["parse-intent", { mode: "automatic", execute: () => ({ kind: "success" }) }]]),
  );
  assert.equal((await worker())?.step, "discover");
  const clarification = await worker();
  assert.equal(clarification?.step, "clarify");
  assert.equal(clarification.state, "waiting_human");
  const bundle = contextBundle.parse(f.runtime.inspectContext(review, projectId, run.id));
  assert.deepEqual(bundle.potentialConflicts[0].conflict, {
    kind: "claim_refuted_by_evidence",
    severity: "blocking",
    status: "detected",
    claim: claim.ref,
    evidence: evidence.ref,
  });
  assert.equal(f.runtime.claim(f.runner, projectId), undefined);
  const feedback = {
    checkpoint: {
      runId: run.id,
      step: clarification.ordinal,
      version: clarification.version,
    },
    requestId: "dismiss-refutation",
    reviewedContext: bundle.ref,
    conflict: bundle.potentialConflicts[0].ref,
    disposition: "dismiss" as const,
    rationale: "Review the test's applicability before accepting the candidate",
  };
  assert.throws(() => f.runtime.feedback(dev, feedback), /authorized/);
  assert.throws(
    () =>
      f.runtime.feedback(review, {
        ...feedback,
        reviewedContext: { ...bundle.ref, contentHash: "0".repeat(64) },
      }),
    /conflict has changed/,
  );
  const dismissed = f.runtime.feedback(review, feedback);
  assert.equal(dismissed.state, "waiting_human");
  assert.equal(dismissed.step, clarification.step);
  assert.equal(dismissed.ordinal, clarification.ordinal);
  assert.equal(dismissed.version, clarification.version + 1);
  assert.deepEqual(f.runtime.feedback(review, feedback), dismissed);
  assert.throws(() => f.runtime.feedback(review, { ...feedback, disposition: "confirm" }), /request key was reused/);
  const confirmed = f.runtime.feedback(review, {
    ...feedback,
    checkpoint: { ...feedback.checkpoint, version: dismissed.version },
    requestId: "confirm-refutation",
    disposition: "confirm",
    rationale: "The test is applicable to the reviewed claim",
  });
  assert.deepEqual(assertions.getRevision(projectId, claim.ref), claim);
  assert.deepEqual(f.runtime.inspectContext(review, projectId, run.id), bundle);
  assert.equal(f.runtime.inspectReview(review, projectId, run.id).contextReady, false);
  assert.equal(f.runtime.claim(f.runner, projectId), undefined);
  const feedbackEvents = f.runtime.inspect(review, run.id).events.filter((event) => event.type === "conflict.feedback");
  assert.equal(feedbackEvents.length, 2);
  assert.equal(feedbackEvents[0].actorId, review);
  assert.deepEqual(feedbackEvents[0].payload.conflictFeedback, {
    context: bundle.ref,
    conflict: feedback.conflict,
    configuration: run.configuration,
    ruleVersion: "deterministic-claims-v1",
    classification: "claim_evidence",
    severity: "blocking",
    claim: claim.ref,
    evidence: evidence.ref,
    sources: [source.ref, source.ref],
    disposition: "dismiss",
    rationale: feedback.rationale,
  });
  const resolution = {
    conflict: bundle.potentialConflicts[0].ref,
    statement: "One account still requires reconciliation",
    rationale: "Revised to reflect the failed reconciliation check",
  };
  const firstAnswer = {
    ...f.gate(confirmed, "approve"),
    conflictResolution: resolution,
  };
  assert.throws(() => f.runtime.answer(dev, firstAnswer), /permission|authorized/);
  const rechecked = f.runtime.answer(review, f.gate(confirmed, "changes_requested"));
  assert.equal(rechecked.step, "discover");
  const stillConflicted = await worker();
  assert.equal(stillConflicted?.step, "clarify");
  assert.throws(
    () =>
      f.runtime.answer(review, {
        ...firstAnswer,
        requestId: "outdated-answer",
      }),
    /checkpoint has changed/,
  );

  const resolvedContext = contextBundle.parse(f.runtime.inspectContext(review, projectId, run.id));
  assert.notDeepEqual(resolvedContext.ref, bundle.ref);
  assert.throws(
    () =>
      f.runtime.feedback(review, {
        ...feedback,
        checkpoint: {
          runId: run.id,
          step: stillConflicted!.ordinal,
          version: stillConflicted!.version,
        },
        requestId: "stale-context-feedback",
      }),
    /conflict has changed/,
  );
  const approved = {
    ...f.gate(stillConflicted, "approve"),
    conflictResolution: resolution,
  };
  const resumed = f.runtime.answer(review, approved);
  assert.equal(resumed.step, "discover");
  assert.deepEqual(f.runtime.answer(review, approved), resumed);
  assert.equal((await worker())?.step, "proposal");
  const replay = f.runtime.replayContext(review, projectId, run.id, bundle.ref);
  assert.deepEqual(replay?.context, bundle);
  assert.equal(replay?.reanalysis.status, "matched");
  const audit = f.runtime.inspect(review, run.id).events.find((event) => event.type === "conflict.resolved");
  assert.ok(audit);
  assert.deepEqual(audit.payload.conflictFeedback, {
    ...(feedbackEvents[0].payload.conflictFeedback as object),
    context: resolvedContext.ref,
    disposition: "resolve",
    rationale: resolution.rationale,
  });
  const superseding = assertions.getRevision(projectId, revisionRef.parse(audit.payload.revisedClaim));
  assert.deepEqual(superseding?.supersedes, claim.ref);
  assert.ok(superseding && "statement" in superseding);
  assert.equal(superseding.statement, resolution.statement);
  assert.equal(superseding.resolutionRationale, resolution.rationale);
  assert.deepEqual(assertions.getRevision(projectId, claim.ref), claim);
  const day = f.clock().toISOString().slice(0, 10);
  const from = `${day}T00:00:00Z`;
  const period = {
    from,
    to: new Date(Date.parse(from) + 86_400_000).toISOString(),
  };
  assert.deepEqual(f.runtime.conflictFeedbackReport(admin, projectId, period).groups, [
    {
      day,
      configuration: run.configuration,
      ruleVersion: "deterministic-claims-v1",
      classification: "claim_evidence",
      severity: "blocking",
      actions: 3,
      confirmed: 1,
      dismissed: 0,
      resolved: 1,
      dismissalRate: 0,
    },
  ]);
});

test("MCP knowledge queries require the pinned step's tool allow-list and live lease", async (t) => {
  const { Client } = await import("@modelcontextprotocol/sdk/client/index.js");
  const { InMemoryTransport } = await import("@modelcontextprotocol/sdk/inMemory.js");
  const { bindWorkflowMcp } = await import("../../../sdd/interfaces/mcp-workflow.ts");
  const { createKnowledgeGraph } = await import("../../../sdd/persistence/knowledge-graph.ts");
  const { createKnowledgeRetrieval } = await import("../../../sdd/persistence/knowledge-retrieval.ts");
  const f = fixture(t);
  const run = f.runtime.start(dev, f.begin);
  f.complete(f.lease("parse-intent"));
  const discover = f.lease("discover-context");
  f.complete(discover, {
    kind: "success",
    discovery: createContextDiscovery(f.db).compile(projectId, run.workItem, run.configuration),
  });
  const store = f.artifacts();
  const artifact = store.publish(
    f.runner,
    projectId,
    {
      id: "current-run-context",
      kind: "context_bundle",
      mediaType: "application/json",
      runId: run.id,
      step: discover.run.ordinal,
    },
    Buffer.from("{}"),
  );
  const lease = f.lease("write-proposal");
  const other = f.runtime.start(dev, {
    ...f.begin,
    requestId: "different-run",
  });
  const otherArtifact = store.publish(
    f.runner,
    projectId,
    {
      id: "other-run-context",
      kind: "context_bundle",
      mediaType: "application/json",
      runId: other.id,
      step: other.ordinal,
    },
    Buffer.from("{}"),
  );
  createKnowledgeEntityStore(f.db).create("other-project", {
    schemaVersion: 0,
    id: "work-1",
    kind: "work_item",
    name: "A durable workflow with hidden project data",
  });
  const credentials = createMachineCredentials(f.db);
  const audit: string[] = [];
  const bind = (leaseId?: string) =>
    bindWorkflowMcp(
      f.runtime,
      credentials,
      {
        graph: createKnowledgeGraph(f.db),
        retrieve: createKnowledgeRetrieval(f.db),
        artifacts: f.artifacts,
      },
      f.runner,
      { projectId, runId: run.id, leaseId },
      (tool, status) => audit.push(`${tool}:${status}`),
    );
  async function connect(leaseId?: string) {
    const client = new Client({ name: "test", version: "1" });
    const server = bind(leaseId)();
    const [input, output] = InMemoryTransport.createLinkedPair();
    await server.connect(output);
    await client.connect(input);
    t.after(async () => {
      await client.close();
      await server.close();
    });
    return client;
  }
  const observer = await connect();
  assert.equal(
    (await observer.listTools()).tools.some(({ name }) => name.startsWith("space_")),
    false,
  );
  const agent = await connect(lease.leaseId);
  assert.deepEqual(
    (await agent.listTools()).tools
      .map(({ name }) => name)
      .filter((name) => name.startsWith("space_"))
      .sort(),
    ["space_brief", "space_get", "space_neighbors", "space_rules_for", "space_search"],
  );
  const search = { name: "space_search", arguments: { query: "durable" } };
  const response = await agent.callTool(search);
  assert.ok(!response.isError);
  assert.match(JSON.stringify(response), /A durable workflow/);
  assert.doesNotMatch(JSON.stringify(response), /hidden project data/);
  const scopeEscape = await agent.callTool({
    ...search,
    arguments: { ...search.arguments, projectId: "other-project" },
  });
  assert.equal(scopeEscape.isError, true);
  const exact = await agent.callTool({
    name: "space_get",
    arguments: { recordType: "entity", ref: run.workItem },
  });
  assert.ok(!exact.isError);
  const incorrect = await agent.callTool({
    name: "space_get",
    arguments: { recordType: "entity", ref: { ...run.workItem, revision: 2 } },
  });
  assert.equal(incorrect.isError, true);
  const brief = await agent.callTool({ name: "space_brief", arguments: {} });
  assert.ok(!brief.isError);
  assert.match(JSON.stringify(brief), /work-1/);

  const artifactTool = await agent.callTool({
    name: "artifact_get",
    arguments: artifact.ref,
  });
  assert.ok(!artifactTool.isError);
  assert.match(JSON.stringify(artifactTool), /current-run-context/);
  const otherRunTool = await agent.callTool({
    name: "artifact_get",
    arguments: otherArtifact.ref,
  });
  assert.equal(otherRunTool.isError, true);
  assert.doesNotMatch(JSON.stringify(otherRunTool), /other-run-context/);

  f.complete(lease);
  assert.equal((await agent.callTool(search)).isError, true);
  assert.ok(audit.includes("space_search:rejected"));
});

test("the workspace backup CLI restores committed run state and verifies every referenced artifact", (t) => {
  const f = fixture(t);
  const run = f.runtime.start(dev, f.begin);
  const blobs = createArtifactBlobs(join(f.directory, "sdd-artifacts"));
  const store = createArtifacts(f.db, blobs, f.clock);
  const blob = store.publish(
    f.runner,
    projectId,
    {
      id: "restore-report",
      kind: "test_report",
      mediaType: "text/plain",
      runId: run.id,
      step: run.ordinal,
    },
    Buffer.from("Stored report"),
  );
  const backupScript = scriptPath(new URL("../../../../scripts/backup-workspace.mjs", import.meta.url));
  const restoreScript = scriptPath(new URL("../../../../scripts/restore-workspace.mjs", import.meta.url));
  const bundle = join(f.directory, "bundle");
  const runCommand = (script: string, ...args: string[]) =>
    spawnSync(process.execPath, [script, ...args], {
      env: { ...process.env, SDD_DB: f.path },
      encoding: "utf8",
    });
  const backedUp = runCommand(backupScript, "--bundle", bundle);
  assert.equal(backedUp.status, 0, backedUp.stderr);
  assert.notEqual(runCommand(backupScript, "--bundle", bundle).status, 0);

  const restored = join(f.directory, "restored");
  const recovered = runCommand(restoreScript, bundle, restored);
  assert.equal(recovered.status, 0, recovered.stderr);
  const db = new DatabaseSync(join(restored, "workspace.sqlite"));
  try {
    const runtime = createWorkflowRuns(db, f.clock);
    assert.deepEqual(runtime.inspect(dev, run.id).run, run);
    const archive = createArtifacts(db, createArtifactBlobs(join(restored, "sdd-artifacts")), f.clock);
    assert.equal(Buffer.from(archive.read(dev, projectId, blob.ref).bytes).toString("utf8"), "Stored report");
    assert.equal(runtime.claim(f.runner, projectId)?.run.id, run.id);
  } finally {
    db.close();
  }
  assert.notEqual(runCommand(restoreScript, bundle, restored).status, 0);

  writeFileSync(join(bundle, "sdd-artifacts", blob.ref.contentHash), "Changed report");
  const rejected = runCommand(restoreScript, bundle, join(f.directory, "tampered"));
  assert.notEqual(rejected.status, 0);
  assert.match(rejected.stderr, /hash does not match/);
  assert.equal(store.read(dev, projectId, blob.ref).bytes.byteLength, 13);
});

test("review inbox approval pins the draft and Context Bundle and commits promotion with its checkpoint", (t) => {
  const f = fixture(t);
  const run = f.runtime.start(dev, f.begin);
  const waiting = f.proposal();
  const project = createLocalProjectAuthority(f.db);
  const reviewerPins = project.authorize(review, projectId, "ticket.approve");
  assert.ok(reviewerPins);
  const pins = reviewerPins;
  const store = createAgentTicketReviewStore(f.db);
  function stage(revision: number) {
    const draft = agentTicket.parse({
      schemaVersion: 0,
      kind: "agent_ticket",
      ref: { id: "review-inbox-draft", revision, contentHash: "0".repeat(64) },
      workItem: run.workItem,
      solution: `Review solution revision ${revision}`,
      citations: [],
      repositoryObservations: [],
      graphReferences: [],
      assumptions: [],
      conflicts: [],
      risks: [],
      acceptanceCriteria: ["Review succeeds"],
      verificationPlan: ["Inspect the workflow"],
      executionPlan: ["Execute the approved revision"],
    });
    draft.ref.contentHash = agentTicketHash(draft);
    store.stageReview({
      projectId,
      artifact: draft,
      state: "needs_review",
      pins,
    });
    return draft;
  }
  const old = stage(1);
  const oldView = f.runtime.inspectReview(review, projectId, run.id);
  assert.ok(oldView.context && oldView.contextReady && oldView.canAnswer);
  assert.equal(f.runtime.inspectReview(dev, projectId, run.id).canAnswer, false);
  assert.equal(f.runtime.reviewInbox(review, projectId).runs[0].run.id, run.id);
  assert.throws(() => f.runtime.inspectReview(review, "other-project", run.id), /unavailable/);
  const template = {
    ...f.gate(waiting, "approve"),
    reviewedDraft: old.ref,
    reviewedContext: oldView.context.ref,
    rationale: "Checked the exact Agent Ticket and its context",
  };
  assert.throws(() => f.runtime.answer(dev, template), /authorized/);
  const latest = stage(2);
  assert.throws(() => f.runtime.answer(review, template), /no longer matches/);
  const comparison = f.runtime.inspectPriorDraft(review, projectId, run.id, latest.ref.id);
  assert.deepEqual(comparison, { current: latest.ref, prior: old });
  const latestRequest = { ...template, reviewedDraft: latest.ref };
  assert.throws(
    () =>
      f.runtime.answer(review, {
        ...latestRequest,
        reviewedContext: {
          ...latestRequest.reviewedContext,
          contentHash: "e".repeat(64),
        },
      }),
    /Context Bundle changed/,
  );
  const approvals = f.db.prepare("SELECT count(*) AS count FROM sdd_executable_tickets");
  assert.equal(approvals.get()?.count, 0);

  project.revokeRole(review, projectId, "approver");
  assert.throws(() => f.runtime.answer(review, latestRequest), /authorized/);
  assert.equal(approvals.get()?.count, 0);
  project.grantRole(review, projectId, "approver");
  const approved = f.runtime.answer(review, latestRequest);
  assert.equal(approved.step, "execute");
  assert.deepEqual(f.runtime.answer(review, latestRequest), approved);
  assert.equal(approvals.get()?.count, 1);
  assert.throws(
    () => f.runtime.answer(review, { ...latestRequest, requestId: "stale-review" }),
    /checkpoint has changed/,
  );
  const event = f.runtime.inspect(review, run.id).events.find(({ type }) => type === "approval.approve");
  assert.deepEqual(event?.payload.draft, latest.ref);
  assert.deepEqual(event?.payload.context, oldView.context.ref);
  assert.equal(event?.payload.rationale, template.rationale);
});

test("a pinned review assignment requires its assignee and expires at its deadline", (t) => {
  const f = fixture(t);
  const base = f.bundle.workflows[0];
  const compiled = compileProjectConfig(
    { ...f.bundle.manifest, revision: 2 },
    new Map([
      [
        f.bundle.manifest.workflows[0].file,
        {
          schemaVersion: 0,
          id: base.definition.id,
          revision: 2,
          start: "assigned-review",
          steps: [
            {
              id: "assigned-review",
              action: "review",
              control: {
                kind: "human_review",
                assignee: review,
                deadlineMs: 60_000,
              },
              transitions: [{ to: "done", condition: "approvalAccepted" }],
            },
            { id: "done", action: "done", terminal: "succeeded" },
          ],
        },
      ],
    ]),
  );
  assert.ok(compiled.bundle, JSON.stringify(compiled.diagnostics));
  const config = createProjectConfigStore(f.db);
  config.stage(admin, compiled.bundle);
  config.activate(admin, compiled.bundle.ref, f.bundle.ref);
  const authority = createLocalProjectAuthority(f.db);
  authority.grantRole(dev, projectId, "approver");

  const run = f.runtime.start(dev, f.begin);
  const inbox = f.runtime.reviewInbox(review, projectId);
  assert.equal(inbox.runs[0].assignment?.assignee, review);
  assert.equal(f.runtime.reviewInbox(review, projectId, 100).runs.length, 0);
  assert.equal(f.runtime.inspectReview(dev, projectId, run.id).canAnswer, false);
  assert.throws(() => f.runtime.answer(dev, f.gate(run, "approve")), /assigned to another actor/);
  assert.equal(f.runtime.inspectReview(review, projectId, run.id).canAnswer, true);
  const firstNotice = f.runtime.workflowNotificationPage(review, projectId);
  assert.equal(firstNotice.unread, 1);
  const [notification] = firstNotice.notifications;
  assert.equal(notification.kind, "approval");
  assert.equal(notification.runId, run.id);
  assert.equal(f.runtime.workflowNotificationPage(dev, projectId).unread, 0);
  const notificationKey = {
    runId: run.id,
    kind: notification.kind,
    eventSequence: notification.eventSequence,
  };
  assert.throws(() => f.runtime.acknowledgeWorkflowNotification(dev, projectId, notificationKey), /unavailable/);
  assert.throws(() => f.runtime.workflowNotificationPage(review, "other-project"), /authorized/);
  f.db.exec(`
    CREATE TRIGGER interrupt_notification BEFORE INSERT ON sdd_workflow_notification_receipts
    BEGIN SELECT RAISE(FAIL, 'notification interrupted'); END;
  `);
  assert.throws(
    () => f.runtime.acknowledgeWorkflowNotification(review, projectId, notificationKey),
    /notification interrupted/,
  );
  assert.deepEqual(f.runtime.inspect(review, run.id).run, run);
  assert.equal(f.runtime.workflowNotificationPage(review, projectId).unread, 1);
  f.db.exec("DROP TRIGGER interrupt_notification");
  const receipt = f.runtime.acknowledgeWorkflowNotification(review, projectId, notificationKey);
  f.restart();
  assert.deepEqual(f.runtime.acknowledgeWorkflowNotification(review, projectId, notificationKey), receipt);
  assert.equal(f.runtime.workflowNotificationPage(review, projectId).unread, 0);
  assert.equal(f.runtime.workflowNotificationPage(review, projectId, 100).notifications.length, 0);

  const other = f.runtime.start(dev, {
    ...f.begin,
    requestId: "review-before-deadline",
  });
  assert.equal(f.runtime.answer(review, f.gate(other, "approve")).state, "succeeded");
  assert.equal(f.runtime.workflowNotificationPage(review, projectId).notifications.length, 1);
  f.tick(60_000);
  const expired = f.runtime.inspectReview(review, projectId, run.id);
  assert.equal(expired.assignment?.expired, true);
  assert.equal(expired.canAnswer, false);
  assert.throws(() => f.runtime.answer(review, f.gate(run, "approve")), /deadline has expired/);
  assert.equal(f.runtime.inspect(review, run.id).run.state, "waiting_human");
  const deadlineNotice = f.runtime.workflowNotificationPage(review, projectId);
  assert.equal(deadlineNotice.unread, 1);
  assert.equal(deadlineNotice.notifications[0].kind, "approval_expired");
  assert.equal(deadlineNotice.notifications[0].eventSequence, notification.eventSequence);
  assert.equal(f.runtime.workflowNotificationPage(dev, projectId).unread, 1);
  assert.equal(f.runtime.workflowNotificationPage(admin, projectId).unread, 1);
  assert.throws(() => f.runtime.acknowledgeWorkflowNotification(review, projectId, notificationKey), /unavailable/);
});

test("discovery completion rejects an omitted invariant or unpinned Context Bundle without advancing", (t) => {
  const f = fixture(t, false, true);
  const run = f.runtime.start(dev, f.begin);
  f.complete(f.lease("parse-intent"));
  const lease = f.lease("discover-context");
  const discovered = createContextDiscovery(f.db).compile(projectId, run.workItem, run.configuration);
  assert.ok(discovered.invariantMatrix?.length);
  const { invariantMatrix: _removed, ...missingRequired } = discovered;
  const { configuration: _unpinned, ...withoutConfiguration } = discovered;
  for (const discovery of [missingRequired, withoutConfiguration]) {
    assert.throws(
      () => f.complete(lease, { kind: "success", discovery }),
      /does not match the current server Context Bundle/,
    );
    const persisted = f.runtime.inspect(review, run.id).run;
    assert.equal(persisted.step, "discover");
    assert.equal(persisted.version, lease.run.version);
    assert.equal(f.runtime.inspectContext(review, projectId, run.id), undefined);
  }
  const completed = f.complete(lease, {
    kind: "success",
    discovery: discovered,
  });
  assert.equal(completed.step, "proposal");
  assert.deepEqual(f.runtime.inspectContext(review, projectId, run.id)?.invariantMatrix, discovered.invariantMatrix);
});

test("confirmed typed claims with different values require a resolved comparison at the clarification checkpoint", async (t) => {
  const { createKnowledgeAssertionStore } = await import("../../../sdd/persistence/knowledge-assertions.ts");
  const { createKnowledgeProvenanceStore } = await import("../../../sdd/persistence/knowledge-provenance.ts");
  const { createLocalWorkflowWorker } = await import("../../../sdd/persistence/local-workflow-worker.ts");
  const f = fixture(t);
  f.tick(Date.now() - f.clock().getTime());
  const run = f.runtime.start(dev, f.begin);
  const snapshots = createKnowledgeProvenanceStore(f.db);
  const claims = createKnowledgeAssertionStore(f.db);
  const policy = snapshots.addSnapshot(projectId, {
    schemaVersion: 0,
    ref: { id: "policy-origin", revision: 1, contentHash: "a".repeat(64) },
    origin: "document",
    locator: "policy:subtotals",
    permissionScope: [],
    fetchedAt: f.clock().toISOString(),
  });
  const observed = snapshots.addSnapshot(projectId, {
    ...policy,
    ref: { ...policy.ref, id: "implementation-origin" },
    origin: "repository",
    locator: "repo:src/money.ts",
  });
  const input = {
    id: "intent",
    proposal: {
      schemaVersion: 0 as const,
      subject: run.workItem,
      truthDomain: "intent" as const,
      statement: "Round before tax",
      comparison: {
        key: "round-before-tax",
        basis: "current-release",
        value: true,
      },
      provenance: [{ snapshot: policy.ref, locator: "policy#rules" }],
    },
  };
  assert.throws(() => claims.confirmVisibleClaim(projectId, dev, input), /authorized human/);
  const intent = claims.confirmVisibleClaim(projectId, review, input);
  const implementation = claims.confirmVisibleClaim(projectId, review, {
    id: "actual",
    proposal: {
      ...input.proposal,
      truthDomain: "implementation",
      statement: "Rounds after tax",
      comparison: { ...input.proposal.comparison, value: false },
      provenance: [{ snapshot: observed.ref, locator: "money.ts#rounding" }],
    },
  });
  claims.confirmVisibleClaim(projectId, review, {
    id: "old-environment",
    proposal: {
      ...input.proposal,
      truthDomain: "implementation",
      statement: "Rounds after tax in legacy environment",
      comparison: {
        ...input.proposal.comparison,
        basis: "legacy-release",
        value: false,
      },
    },
  });
  const worker = createLocalWorkflowWorker(
    f.db,
    f.directory,
    projectId,
    f.runner,
    f.artifacts(),
    new Map([["parse-intent", { mode: "automatic", execute: () => ({ kind: "success" }) }]]),
  );
  assert.equal((await worker())?.step, "discover");
  const waiting = await worker();
  assert.equal(waiting?.step, "clarify");
  assert.equal(waiting.state, "waiting_human");
  const context = f.runtime.inspectContext(review, projectId, run.id);
  assert.equal(context?.potentialConflicts.length, 1);
  const [entry] = context.potentialConflicts;
  assert.deepEqual(entry.conflict, {
    kind: "incompatible_claim_values",
    severity: "blocking",
    status: "detected",
    classification: "intent_implementation",
    claim: implementation.ref,
    conflictingClaim: intent.ref,
    key: "round-before-tax",
    basis: "current-release",
    value: false,
    conflictingValue: true,
  });
  assert.deepEqual(entry.citations, [...implementation.provenance, ...intent.provenance]);
  const resolution = {
    ...f.gate(waiting, "approve"),
    reviewedContext: context.ref,
    conflictResolution: {
      conflict: entry.ref,
      reviewedClaim: implementation.ref,
      statement: "Rounds before tax in the current release",
      rationale: "Verified against repository and policy",
      value: true,
    },
  };
  assert.throws(
    () =>
      f.runtime.answer(review, {
        ...resolution,
        conflictResolution: { ...resolution.conflictResolution, value: false },
      }),
    /must reconcile the reviewed values/,
  );
  assert.equal(f.runtime.answer(review, resolution).step, "discover");
  assert.equal((await worker())?.step, "proposal");
  const event = f.runtime.inspect(review, run.id).events.find(({ type }) => type === "conflict.resolved");
  const revised = claims.getRevision(projectId, revisionRef.parse(event?.payload.revisedClaim));
  assert.ok(revised && "statement" in revised);
  assert.equal(revised.comparison?.value, true);
  assert.deepEqual(revised.supersedes, implementation.ref);
  assert.deepEqual(claims.getRevision(projectId, implementation.ref), implementation);
});

test("project-opted advisory candidates have current evidence and feedback without changing execution readiness", (t) => {
  const f = fixture(t);
  const configs = createProjectConfigStore(f.db);
  const sources = createSourceImports(f.db);
  const snapshot = sources.manual(projectId, {
    key: "advisory-fixture",
    title: "Current contract",
    text: "The implementation should use the approved limit",
  }).snapshot;
  const assertions = createKnowledgeAssertionStore(f.db);
  const common = {
    schemaVersion: 0 as const,
    subject: f.begin.workItem,
    lifecycle: "active" as const,
    freshness: "current" as const,
    scope: [],
    provenance: [{ snapshot: snapshot.ref, locator: snapshot.locator }],
  };
  const actor = { id: review, kind: "human" } as const;
  const approved = assertions.saveClaim(projectId, actor, "approved-limit", {
    ...common,
    epistemicStatus: "confirmed",
    truthDomain: "intent",
    statement: "Limit is 20",
    comparison: { key: "limit", basis: "current-release", value: 20 },
  });
  const guess = assertions.saveClaim(projectId, actor, "observed-limit", {
    ...common,
    epistemicStatus: "inferred",
    truthDomain: "implementation",
    statement: "Possible implementation limit is 40",
    comparison: { key: "limit", basis: "current-release", value: 40 },
  });
  const defaultCandidates = createContextDiscovery(f.db).advisoryCandidates(projectId, f.begin.workItem, f.bundle.ref);
  assert.deepEqual(defaultCandidates, []);
  const manifest = {
    ...f.bundle.manifest,
    revision: 2,
    conflictSensitivity: { minimumScore: 75, maxCandidates: 3 },
  };
  const files = new Map([[manifest.workflows[0].file, f.bundle.workflows[0].definition]]);
  assert.equal(
    compileProjectConfig(
      {
        ...manifest,
        conflictSensitivity: { minimumScore: 101, maxCandidates: 3 },
      },
      files,
    ).bundle,
    undefined,
  );
  assert.equal(
    compileProjectConfig(
      {
        ...manifest,
        conflictSensitivity: { minimumScore: 75, maxCandidates: 0 },
      },
      files,
    ).bundle,
    undefined,
  );
  const configured = compileProjectConfig(manifest, files).bundle;
  assert.ok(configured);
  assert.throws(() => configs.stage(dev, configured), /authorized human administrator/);
  configs.stage(admin, configured);
  configs.activate(admin, configured.ref, f.bundle.ref);
  const run = f.runtime.start(dev, f.begin);
  f.complete(f.lease("parse-intent"));
  f.complete(f.lease("discover-context"), {
    kind: "success",
    discovery: createContextDiscovery(f.db).compile(projectId, run.workItem, run.configuration),
  });
  const waiting = f.complete(f.lease("write-proposal"));
  assert.equal(waiting.state, "waiting_human");
  const detail = f.runtime.inspectReview(review, projectId, run.id);
  assert.equal(detail.contextReady, true);
  assert.ok(detail.context);
  assert.deepEqual(detail.context.potentialConflicts, []);
  assert.deepEqual(detail.conflictCandidates?.sensitivity, manifest.conflictSensitivity);
  const [candidate] = detail.conflictCandidates?.candidates ?? [];
  assert.ok(candidate);
  assert.equal(candidate.rankScore, 75);
  assert.equal(candidate.kind, "incompatible_claim_values");
  assert.deepEqual(candidate.claim, guess.ref);
  assert.deepEqual(candidate.conflictingClaim, approved.ref);
  const feedback = {
    checkpoint: {
      runId: run.id,
      step: waiting.ordinal,
      version: waiting.version,
    },
    reviewedContext: detail.context.ref,
    requestId: "candidate-review",
    conflict: candidate.ref,
    disposition: "confirm" as const,
    rationale: "Investigate the provisional observation",
  };
  assert.throws(() => f.runtime.feedback(dev, feedback), /authorized/);
  const approvalNotice = f.runtime.workflowNotificationPage(review, projectId).notifications[0];
  const acknowledgedNotice = f.runtime.acknowledgeWorkflowNotification(review, projectId, {
    runId: run.id,
    eventSequence: approvalNotice.eventSequence,
    kind: approvalNotice.kind,
  });
  const next = f.runtime.feedback(review, feedback);
  assert.deepEqual(f.runtime.feedback(review, feedback), next);
  assert.equal(next.state, "waiting_human");
  assert.deepEqual(f.runtime.workflowNotificationPage(review, projectId).notifications, [acknowledgedNotice]);
  const audit = f.runtime.inspect(review, run.id).events.find(({ type }) => type === "conflict.feedback");
  assert.ok(audit);
  assert.deepEqual(audit.payload.conflictFeedback, {
    context: detail.context.ref,
    conflict: candidate.ref,
    configuration: configured.ref,
    ruleVersion: "advisory-claims-v1",
    classification: "intent_implementation",
    severity: "advisory",
    claim: guess.ref,
    conflictingClaim: approved.ref,
    sources: [snapshot.ref, snapshot.ref],
    ranking: {
      sensitivity: manifest.conflictSensitivity,
      rankScore: 75,
      scope: [],
      subject: run.workItem,
      relationshipPath: [],
    },
    disposition: "confirm",
    rationale: feedback.rationale,
  });
  assert.deepEqual(assertions.getRevision(projectId, guess.ref), guess);
  assert.deepEqual(assertions.getRevision(projectId, approved.ref), approved);
  const afterFeedback = f.runtime.inspectReview(review, projectId, run.id);
  assert.equal(afterFeedback.contextReady, true);
  assert.deepEqual(afterFeedback.context, detail.context);
  const reconsidered = f.runtime.feedback(review, {
    ...feedback,
    requestId: "reconsider-candidate",
    checkpoint: { ...feedback.checkpoint, version: next.version },
    disposition: "dismiss",
    rationale: "The provisional observation needs a more precise comparison basis",
  });
  const period = {
    from: "2026-12-14T00:00:00Z",
    to: "2026-12-15T00:00:00Z",
  };
  assert.throws(() => f.runtime.conflictFeedbackReport(review, projectId, period), /authorized/);
  assert.throws(() => f.runtime.conflictFeedbackReport(admin, "other-project", period), /authorized/);
  createLocalProjectAuthority(f.db).grantRole(admin, "other-project", "project_admin");
  assert.deepEqual(f.runtime.conflictFeedbackReport(admin, "other-project", period).groups, []);
  assert.deepEqual(f.runtime.conflictFeedbackReport(admin, projectId, period), {
    projectId,
    ...period,
    offset: 0,
    hasMore: false,
    legacyUnversionedResolutions: 0,
    groups: [
      {
        day: "2026-12-14",
        configuration: configured.ref,
        ruleVersion: "advisory-claims-v1",
        classification: "intent_implementation",
        severity: "advisory",
        rankScore: 75,
        sensitivity: manifest.conflictSensitivity,
        actions: 2,
        confirmed: 0,
        dismissed: 1,
        resolved: 0,
        dismissalRate: 1,
      },
    ],
  });
  assert.deepEqual(f.runtime.conflictFeedbackReport(admin, projectId, { ...period, offset: 1 }).groups, []);
  assert.deepEqual(
    f.runtime.conflictFeedbackReport(admin, projectId, {
      from: period.to,
      to: "2026-12-16T00:00:00Z",
    }).groups,
    [],
  );
  assertions.saveClaim(
    projectId,
    actor,
    guess.ref.id,
    {
      ...common,
      epistemicStatus: "inferred",
      truthDomain: "implementation",
      statement: "Inspection indicates limit is 20",
      comparison: { key: "limit", basis: "current-release", value: 20 },
    },
    guess.ref,
  );
  assert.throws(
    () =>
      f.runtime.feedback(review, {
        ...feedback,
        checkpoint: { ...feedback.checkpoint, version: reconsidered.version },
        requestId: "stale-candidate",
      }),
    /conflict has changed/,
  );
  const afterRevision = f.runtime.inspectReview(review, projectId, run.id);
  assert.equal(afterRevision.contextReady, true);
  assert.deepEqual(afterRevision.conflictCandidates?.candidates, []);
  const executable = f.ticket();
  assert.equal(f.runtime.answer(review, f.gate(reconsidered, "approve", executable)).step, "execute");
  configs.activate(admin, f.bundle.ref, configured.ref);
  assert.equal(f.runtime.inspectReview(review, projectId, run.id).conflictCandidates, undefined);
});
