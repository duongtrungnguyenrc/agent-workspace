import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { createKnowledgeAssertionStore } from "../../../sdd/persistence/knowledge-assertions.ts";
import { createKnowledgeEntityStore } from "../../../sdd/persistence/knowledge-entities.ts";
import {
  createAdvisoryConflictRanker,
  createKnowledgeConflictDetector,
} from "../../../sdd/persistence/knowledge-conflicts.ts";
import { createKnowledgeGraph } from "../../../sdd/persistence/knowledge-graph.ts";
import { createKnowledgeRetrieval } from "../../../sdd/persistence/knowledge-retrieval.ts";
import { createKnowledgeProvenanceStore } from "../../../sdd/persistence/knowledge-provenance.ts";
import { createLocalProjectAuthority } from "../../../sdd/persistence/local-project-authority.ts";
import { createMachineCredentials } from "../../../sdd/persistence/machine-credentials.ts";
import { applySddMigrations } from "../../../sdd/persistence/migrations.ts";
import { writeTransaction } from "../../../sdd/persistence/transaction.ts";

const project = "project-1";
const human = { id: "human-1", kind: "human" } as const;
const agentActor = { id: "agent-1", kind: "agent" } as const;
const fetchedAt = "2026-01-01T12:00:00Z";

function fixture() {
  const db = new DatabaseSync(":memory:");
  writeTransaction(db, () => applySddMigrations(db));
  const authority = createLocalProjectAuthority(db);
  const pin = { id: "policy", revision: 1, contentHash: "a".repeat(64) };
  for (const id of [project, "project-2"]) {
    authority.putProject({
      id,
      policy: pin,
      configuration: { ...pin, id: "configuration" },
    });
  }
  authority.createActor(human);
  authority.createActor(agentActor);
  const credentials = createMachineCredentials(db);
  const { token } = credentials.issue({
    actorId: agentActor.id,
    projectId: project,
    actions: ["proposal.prepare"],
    expiresAt: "2100-01-01T00:00:00Z",
  });
  const agent = credentials.authenticate(token, project, "proposal.prepare");
  assert.ok(agent);
  authority.grantRole(human.id, project, "approver");
  const snapshots = createKnowledgeProvenanceStore(db);
  const source = snapshots.addSnapshot(project, {
    schemaVersion: 0,
    ref: { ...pin, id: "source" },
    origin: "repository",
    locator: "repo:design",
    fetchedAt,
    permissionScope: ["engineering"],
  });
  const citations = [{ snapshot: source.ref, locator: "spec#rules" }];
  const entities = createKnowledgeEntityStore(db);
  const assertions = createKnowledgeAssertionStore(db);
  const graph = createKnowledgeGraph(db);
  const module = (id: string) =>
    entities.create(project, {
      schemaVersion: 0,
      id,
      kind: "module",
      name: id,
    });
  const common = {
    schemaVersion: 0,
    truthDomain: "intent",
    epistemicStatus: "confirmed",
    lifecycle: "active",
    freshness: "current",
    scope: [],
  } as const;
  const assertion = { ...common, scope: [], provenance: citations };
  return {
    db,
    agent,
    credentials,
    source,
    snapshots,
    entities,
    assertions,
    graph,
    module,
    assertion,
  };
}

test("claim revisions and supporting and refuting evidence preserve exact project provenance", (t) => {
  const { db, agent, credentials, source, snapshots, assertions, module, assertion } = fixture();
  t.after(() => db.close());
  const subject = module("ledger").ref;
  const claim = {
    ...assertion,
    subject,
    statement: "Reconciliation is required",
  };
  assert.throws(() => assertions.saveClaim(project, agent, "claim-1", claim), /authorized human/);
  assert.throws(() => assertions.saveClaim("project-2", human, "claim-1", claim), /lacks permission/);
  const missing = {
    ...claim,
    provenance: [{ snapshot: { ...source.ref, revision: 2 }, locator: "missing" }],
  };
  assert.throws(() => assertions.saveClaim(project, human, "claim-1", missing), /FOREIGN KEY/);

  assert.throws(
    () =>
      assertions.saveClaim("project-2", agent, "claim-1", {
        ...claim,
        epistemicStatus: "inferred",
      }),
    /Machine credential lacks permission/,
  );
  credentials.revoke(agent.credentialId, project);
  assert.throws(
    () =>
      assertions.saveClaim(project, agent, "claim-1", {
        ...claim,
        epistemicStatus: "inferred",
      }),
    /Machine credential lacks permission/,
  );

  const first = assertions.saveClaim(project, human, "claim-1", claim);
  const next = assertions.saveClaim(
    project,
    human,
    "claim-1",
    { ...claim, statement: "Reconcile before closing" },
    first.ref,
  );
  assert.deepEqual(next.supersedes, first.ref);
  assert.deepEqual(assertions.getRevision(project, first.ref), first);
  assert.equal(assertions.getRevision("project-2", first.ref), undefined);
  assert.throws(() => assertions.saveClaim(project, human, "claim-1", claim, first.ref), /changed/);

  for (const relation of ["supports", "refutes"] as const) {
    snapshots.linkEvidence(project, {
      schemaVersion: 0,
      ref: { id: relation, revision: 1, contentHash: "c".repeat(64) },
      claim: first.ref,
      relation,
      provenance: claim.provenance[0],
      observedAt: fetchedAt,
      freshness: "current",
    });
  }
  assert.deepEqual(
    snapshots.evidenceForClaim(project, first.ref).map(({ relation }) => relation),
    ["refutes", "supports"],
  );
  assert.deepEqual(snapshots.evidenceForClaim(project, next.ref), []);
  assert.deepEqual(snapshots.evidenceForClaim("project-2", first.ref), []);
});

test("graph traversal is deterministic, bounded, and excludes restricted or stale pins", (t) => {
  const { db, agent, source, snapshots, entities, assertions, module, graph, assertion } = fixture();
  t.after(() => db.close());
  const start = module("start");
  const middle = module("middle");
  const leaf = module("leaf");
  const inferred = module("uncertain");
  const edge = {
    ...assertion,
    predicate: "depends_on",
    origin: "explicit",
  } as const;

  const first = assertions.saveRelationship(project, human, "first", {
    ...edge,
    subject: start.ref,
    object: middle.ref,
  });
  const second = assertions.saveRelationship(project, human, "second", {
    ...edge,
    subject: middle.ref,
    object: leaf.ref,
  });
  const hypothesis = assertions.saveRelationship(project, agent, "uncertain", {
    ...edge,
    subject: middle.ref,
    object: inferred.ref,
    origin: "ai_inferred",
    epistemicStatus: "inferred",
  });
  assert.throws(
    () =>
      assertions.saveRelationship(project, human, "cycle", {
        ...edge,
        subject: leaf.ref,
        object: start.ref,
      }),
    /cycle/,
  );

  const query = {
    start: start.ref.id,
    predicates: ["depends_on"] as const,
    scopes: ["engineering"],
  };
  const options = { ...query, predicates: [...query.predicates] };
  const result = graph.traverse(project, options);
  assert.deepEqual(
    result.matches.map(({ path }) => path),
    [[first.ref], [first.ref, second.ref]],
  );
  assert.deepEqual(graph.traverse(project, options), result);
  assert.equal(graph.traverse(project, { ...options, depth: 1 }).matches.length, 1);
  assert.equal(graph.traverse(project, { ...options, limit: 1 }).truncated, true);
  assert.deepEqual(graph.traverse(project, { ...options, scopes: [] }).matches, []);
  assert.deepEqual(graph.traverse("project-2", options).matches, []);
  assert.equal(
    graph.traverse(project, { ...options, includeInferred: true }).matches.at(-1)?.relationship.ref.id,
    hypothesis.ref.id,
  );

  // A new entity revision makes the old pin unsuitable for current traversal.
  const revisedLeaf = entities.revise(project, leaf.ref, { name: "new leaf" });
  assert.ok(revisedLeaf);
  assert.equal(graph.traverse(project, options).matches.length, 1);
  assert.deepEqual(assertions.getRevision(project, second.ref), second);

  // A newer observation of the source leaves the previous snapshot readable for replay.
  snapshots.addSnapshot(project, {
    ...source,
    ref: { ...source.ref, revision: 2, contentHash: "d".repeat(64) },
  });
  assert.deepEqual(graph.traverse(project, options).matches, []);
  assert.deepEqual(snapshots.getSnapshot(project, source.ref), source);
});

test("KG-03 incoming traversal preserves edge direction and returns only visible pinned nodes", (t) => {
  const { db, source, snapshots, entities, assertions, module, graph, assertion } = fixture();
  t.after(() => db.close());
  const a = module("alpha");
  const b = module("beta");
  const c = module("gamma");
  const isolated = module("isolated");
  const restricted = entities.create(project, {
    schemaVersion: 0,
    id: "hidden",
    kind: "module",
    name: "Restricted label",
    sources: [source.ref],
  });
  const publicSource = snapshots.addSnapshot(project, {
    ...source,
    ref: { ...source.ref, id: "public" },
    permissionScope: [],
  });
  const connect = (id: string, subject: typeof a.ref, object: typeof a.ref) =>
    assertions.saveRelationship(project, human, id, {
      ...assertion,
      provenance: [{ snapshot: publicSource.ref, locator: "spec#rules" }],
      predicate: "relates_to",
      origin: "explicit",
      subject,
      object,
    });
  const incoming = connect("incoming", a.ref, b.ref);
  const outgoing = connect("outgoing", b.ref, c.ref);
  const cycle = connect("cycle", c.ref, a.ref);
  connect("restricted", restricted.ref, b.ref);
  const options = {
    start: b.ref.id,
    predicates: ["relates_to" as const],
    direction: "incoming" as const,
    includeNodes: true,
    depth: 1,
  };
  const result = graph.traverse(project, options);
  assert.deepEqual(result.matches, [{ relationship: incoming, path: [incoming.ref] }]);
  assert.deepEqual(
    result.nodes?.map(({ name, ref }) => [name, ref]),
    [
      [b.name, b.ref],
      [a.name, a.ref],
    ],
  );
  const both = graph.traverse(project, { ...options, direction: "both", depth: 3 });
  assert.deepEqual(
    both.matches.map(({ relationship }) => relationship.ref.id).sort(),
    [cycle.ref.id, incoming.ref.id, outgoing.ref.id].sort(),
  );
  assert.equal(both.truncated, false);
  assert.equal(graph.traverse(project, { ...options, start: restricted.ref.id }).nodes?.length, 0);
  const overview = graph.overview(project);
  assert.deepEqual(
    overview.nodes.map(({ ref }) => ref),
    [a.ref, b.ref, c.ref, isolated.ref],
  );
  assert.deepEqual(overview.relationships.map(({ ref }) => ref.id).sort(), ["cycle", "incoming", "outgoing"]);
  assert.deepEqual(graph.overview("project-2"), { nodes: [], relationships: [] });
});

test("entity source pins must resolve to exact revisions in the same project", (t) => {
  const { db, entities, source } = fixture();
  t.after(() => db.close());
  const input = {
    schemaVersion: 0,
    id: "source-backed",
    name: "Source-backed Work Item",
    kind: "work_item",
  } as const;
  assert.throws(
    () => entities.create("project-2", { ...input, sources: [source.ref] }),
    /source revision is unavailable/,
  );
  assert.throws(
    () => entities.create(project, { ...input, sources: [{ ...source.ref, revision: 2 }] }),
    /source revision is unavailable/,
  );
  const created = entities.create(project, { ...input, sources: [source.ref] });
  const updated = entities.revise(project, created.ref, { name: "Renamed Work Item" });
  assert.deepEqual(updated?.sources, [source.ref]);
});

test("work item ancestry uses typed, revision-pinned child_of relationships", (t) => {
  const { db, entities, assertions, assertion } = fixture();
  t.after(() => db.close());
  const graph = createKnowledgeGraph(db);
  const add = (id: string) => entities.create(project, { schemaVersion: 0, id, name: id, kind: "work_item" });
  const child = add("legacy-child");
  const parent = add("legacy-parent");
  const root = add("legacy-root");
  const link = (id: string, subject: typeof child.ref, object: typeof child.ref) =>
    assertions.saveRelationship(project, human, id, {
      ...assertion,
      subject,
      object,
      predicate: "child_of",
      origin: "source_derived",
    });
  const first = link("child-parent", child.ref, parent.ref);
  const second = link("parent-root", parent.ref, root.ref);
  const result = graph.traverse(project, {
    start: child.ref.id,
    predicates: ["child_of"],
    scopes: ["engineering"],
  });
  assert.deepEqual(
    result.matches.map(({ path }) => path),
    [[first.ref], [first.ref, second.ref]],
  );
  assert.throws(() => link("root-child", root.ref, child.ref), /cycle/);
});

test("retrieval applies project, revision, citation and evidence scopes before ranking", (t) => {
  const { db, source, snapshots, entities, assertions, module, assertion } = fixture();
  t.after(() => db.close());
  const retrieve = createKnowledgeRetrieval(db);
  const publicSource = snapshots.addSnapshot(project, {
    ...source,
    locator: "repo:ledger-reconciliation",
    ref: { ...source.ref, id: "public-ledger" },
    permissionScope: [],
  });
  const subject = entities.create(project, {
    schemaVersion: 0,
    id: "ledger",
    kind: "module",
    name: "Ledger",
    description: "Reconciliation and corrections",
    sources: [publicSource.ref],
  });
  entities.create("project-2", {
    schemaVersion: 0,
    id: subject.ref.id,
    kind: "module",
    name: "Reconciliation",
    description: "Other project",
  });
  entities.create(project, {
    schemaVersion: 0,
    id: "restricted-module",
    kind: "module",
    name: "Restricted reconciliation procedures",
    sources: [source.ref],
  });
  const publicCitation = {
    snapshot: publicSource.ref,
    locator: "ledger#rules",
  };
  const saved = assertions.saveClaim(project, human, "reconciliation-claim", {
    ...assertion,
    subject: subject.ref,
    statement: "Reconciliation is required",
    provenance: [publicCitation],
  });
  const hidden = assertions.saveClaim(project, human, "private-claim", {
    ...assertion,
    subject: subject.ref,
    statement: "Reconciliation for confidential customers",
  });
  const support = snapshots.linkEvidence(project, {
    schemaVersion: 0,
    ref: {
      id: "reconciliation-proof",
      revision: 1,
      contentHash: "c".repeat(64),
    },
    claim: saved.ref,
    relation: "supports",
    provenance: publicCitation,
    observedAt: fetchedAt,
    freshness: "current",
  });
  snapshots.linkEvidence(project, {
    ...support,
    ref: { ...support.ref, id: "reconciliation-private-proof" },
    provenance: assertion.provenance[0],
  });
  const root = module("payments");
  assertions.saveRelationship(project, human, "ledger-link", {
    ...assertion,
    subject: root.ref,
    object: subject.ref,
    provenance: [publicCitation],
    predicate: "depends_on",
    origin: "explicit",
  });
  const input = { query: "reconciliation", limit: 2 } as const;
  const first = retrieve(project, input);
  assert.equal(first.nextOffset, 2);
  assert.deepEqual(first.matches[0].record, {
    type: "claim",
    claim: saved,
    evidence: [support],
    evidenceTruncated: false,
  });
  assert.equal(first.matches[1].record.type, "entity");
  const second = retrieve(project, { ...input, offset: 2 });
  assert.equal(second.nextOffset, null);
  assert.deepEqual(
    second.matches.map(({ record }) => record.type),
    ["evidence", "source"],
  );
  assert.deepEqual(retrieve("project-2", input).matches[0].record, {
    type: "entity",
    entity: entities.get("project-2", subject.ref.id),
  });
  assert.equal(retrieve(project, { query: "confidential" }).matches.length, 0);
  assert.deepEqual(retrieve(project, { query: "confidential" }, ["engineering"]).matches[0].record, {
    type: "claim",
    claim: hidden,
    evidence: [],
    evidenceTruncated: false,
  });
  assert.equal(retrieve(project, { query: "reconciliation OR confidential*" }).matches.length, 0);
  assert.equal(retrieve(project, { ...input, truthDomain: "verification" }).matches.length, 0);
  assert.throws(() => retrieve(project, { ...input, limit: 101 }));
  const expanded = retrieve(project, {
    ...input,
    graph: { start: root.ref.id, predicates: ["depends_on"], depth: 1 },
  });
  assert.equal(expanded.graph?.matches[0].relationship.object.id, subject.ref.id);

  const revised = entities.revise(project, subject.ref, { name: "Clearing" });
  assert.ok(revised);
  assert.equal(retrieve(project, { query: "ledger", recordType: "entity" }).matches[0].rank, "exact_id");
  assert.equal(retrieve(project, { query: "clearing" }).matches.length, 1);
  assert.equal(retrieve(project, { query: "reconciliation", recordType: "claim" }).matches.length, 0);
  assert.equal(retrieve(project, { query: "reconciliation", recordType: "evidence" }).matches.length, 0);

  snapshots.addSnapshot(project, {
    ...publicSource,
    ref: { ...publicSource.ref, revision: 2, contentHash: "b".repeat(64) },
    permissionScope: ["engineering"],
  });
  assert.equal(retrieve(project, { query: "clearing" }).matches.length, 0);
  assert.equal(retrieve(project, { query: "reconciliation", recordType: "source" }).matches.length, 0);
});

test("full text migration backfills current records and reapplying migrations preserves a single index entry", (t) => {
  const { db, entities, module } = fixture();
  t.after(() => db.close());
  db.exec(`
    DROP TRIGGER sdd_index_entity_insert;
    DROP TRIGGER sdd_index_claim_insert;
    DROP TRIGGER sdd_index_source_insert;
    DROP TRIGGER sdd_index_evidence_insert;
    DROP TABLE sdd_knowledge_fts;
    DROP TABLE sdd_source_imports;
    DROP TABLE sdd_source_refreshes;
    DROP TABLE sdd_invariant_waivers;
    DROP TABLE sdd_context_replay_graphs;
    DROP TABLE sdd_workflow_notification_receipts;
    DROP TABLE sdd_git_commit_approvals;
    DROP TABLE sdd_git_commit_candidates;
    DROP TABLE sdd_execution_worktrees;
    DROP TABLE sdd_decision_link_change_reviews;
    DROP TABLE sdd_decision_link_changes;
    DROP TABLE sdd_decision_change_reviews;
    DROP TABLE sdd_decision_changes;
    DROP TABLE sdd_source_change_reviews;
    DROP TABLE sdd_source_changes;
    DROP TABLE sdd_policy_decisions;
    DELETE FROM sdd_schema_migrations WHERE name IN (
      'knowledge_full_text_index', 'source_import_history',
      'managed_policy_decisions', 'source_refresh_availability', 'invariant_waiver_history',
      'source_change_reviews', 'decision_change_reviews', 'decision_link_change_reviews',
      'context_replay_graphs', 'execution_worktrees', 'git_commit_approvals', 'workflow_notification_receipts'
    );
  `);
  const original = module("runtime");
  const current = entities.revise(project, original.ref, {
    name: "Scheduling",
  });
  for (let attempt = 0; attempt < 2; attempt++) {
    writeTransaction(db, () => applySddMigrations(db));
  }
  const retrieve = createKnowledgeRetrieval(db);
  assert.deepEqual(
    retrieve(project, { query: "scheduling" }).matches.map(({ record }) => record),
    [{ type: "entity", entity: current }],
  );
  assert.equal(db.prepare("SELECT count(*) AS count FROM sdd_knowledge_fts WHERE kind = 'entity'").get()?.count, 1);
});

test("conflict detection uses only reachable current claim and refutation pins", (t) => {
  const { db, snapshots, source, assertions, module, assertion } = fixture();
  t.after(() => db.close());
  const allowed = snapshots.addSnapshot(project, {
    ...source,
    ref: { ...source.ref, id: "policy-source" },
    permissionScope: [],
  });
  const observation = snapshots.addSnapshot(project, {
    ...allowed,
    ref: { ...allowed.ref, id: "test-source" },
  });
  const subject = module("accounting").ref;
  const claim = assertions.saveClaim(project, human, "accounting-policy", {
    ...assertion,
    subject,
    statement: "Account totals are reconciled",
    provenance: [{ snapshot: allowed.ref, locator: "policy#entries" }],
  });
  const refutation = snapshots.linkEvidence(project, {
    schemaVersion: 0,
    ref: {
      id: "reconciliation-failure",
      revision: 1,
      contentHash: "c".repeat(64),
    },
    claim: claim.ref,
    relation: "refutes",
    provenance: { snapshot: observation.ref, locator: "run#failing" },
    observedAt: fetchedAt,
    freshness: "current",
  });
  snapshots.linkEvidence(project, {
    ...refutation,
    ref: { ...refutation.ref, id: "restricted-refutation" },
    provenance: { snapshot: source.ref, locator: "internal#private" },
  });
  snapshots.linkEvidence(project, {
    ...refutation,
    ref: { ...refutation.ref, id: "supporting-observation" },
    relation: "supports",
  });
  const detect = createKnowledgeConflictDetector(db);
  assert.deepEqual(detect(project, new Map(), fetchedAt, 10), []);
  const path = [{ ...subject, id: "reachable-module-edge" }];
  const paths = new Map([[subject.id, path]]);
  assert.deepEqual(detect("project-2", paths, fetchedAt, 10), []);
  const results = detect(project, paths, fetchedAt, 10);
  assert.equal(results.length, 1);
  assert.deepEqual(results[0].conflict, {
    kind: "claim_refuted_by_evidence",
    status: "detected",
    severity: "blocking",
    claim: claim.ref,
    evidence: refutation.ref,
  });
  assert.deepEqual(results[0].relationshipPath, path);
  assert.deepEqual(results[0].citations, [...claim.provenance, refutation.provenance]);
  assert.deepEqual(detect(project, paths, fetchedAt, 10), results);

  snapshots.addSnapshot(project, {
    ...observation,
    ref: { ...observation.ref, revision: 2, contentHash: "f".repeat(64) },
  });
  assert.deepEqual(detect(project, paths, fetchedAt, 10), []);
});

test("hybrid retrieval ranks graph constraints without treating an inferred shortcut as authority", (t) => {
  const { db, source, snapshots, entities, assertions, module } = fixture();
  t.after(() => db.close());
  const evidenceSource = snapshots.addSnapshot(project, {
    ...source,
    ref: { ...source.ref, id: "reviewed-source" },
    permissionScope: [],
  });
  const origin = module("review-root").ref;
  const bridge = module("bridge").ref;
  const central = module("central").ref;
  const guessed = module("guessed").ref;
  const required = entities.create(project, {
    id: "limitation",
    kind: "invariant",
    schemaVersion: 0,
    name: "Ledger invariants",
  });
  const suggestion = entities.create(project, {
    id: "maybe",
    kind: "decision",
    schemaVersion: 0,
    name: "An unrelated decision",
  });
  module("invoice-label");
  function edge(
    id: string,
    subject: typeof origin,
    object: typeof origin,
    predicate: "constrained_by" | "relates_to" | "depends_on",
    inferred = false,
  ) {
    return assertions.saveRelationship(project, human, id, {
      schemaVersion: 0,
      subject,
      object,
      predicate,
      truthDomain: "intent",
      epistemicStatus: inferred ? "inferred" : "confirmed",
      freshness: "current",
      lifecycle: "active",
      origin: inferred ? "ai_inferred" : "explicit",
      scope: [],
      provenance: [{ snapshot: evidenceSource.ref, locator: "policy#order" }],
    });
  }
  edge("inferred-shortcut", origin, central, "relates_to", true);
  const first = edge("trusted-bridge", origin, bridge, "depends_on");
  const second = edge("trusted-central", bridge, central, "depends_on");
  const third = edge("trusted-invariant", central, required.ref, "constrained_by");
  edge("inferred-node", origin, guessed, "relates_to", true);
  edge("suggestion", guessed, suggestion.ref, "constrained_by");

  const retrieve = createKnowledgeRetrieval(db);
  const result = retrieve(project, {
    query: "invoice extra tokens",
    matchMode: "any",
    limit: 10,
    graph: {
      start: origin.id,
      predicates: ["relates_to", "depends_on", "constrained_by"],
      depth: 3,
      includeInferred: true,
    },
  });
  assert.equal(result.matches[0].related?.required, true);
  const match = result.matches.find(
    ({ record }) => record.type === "entity" && record.entity.ref.id === required.ref.id,
  );
  assert.equal(match?.rank, "graph");
  assert.deepEqual(match?.related?.path, [first.ref, second.ref, third.ref]);
  assert.equal(match?.related?.trust, "confirmed");
  const guessedRecord = result.matches.find(
    ({ record }) => record.type === "entity" && record.entity.ref.id === suggestion.ref.id,
  );
  assert.equal(guessedRecord?.related?.required, false);
  assert.equal(guessedRecord?.related?.trust, "inferred");
  assert.deepEqual(result.blockingConflicts, []);
  assert.deepEqual(retrieve("project-2", { query: "invoice extra tokens", matchMode: "any" }).matches, []);
});

test("typed comparisons keep different applicability scopes and inferred observations from blocking", (t) => {
  const { db, source, snapshots, assertions, module, assertion } = fixture();
  t.after(() => db.close());
  const citation = snapshots.addSnapshot(project, {
    ...source,
    ref: { ...source.ref, id: "available-comparison-source" },
    permissionScope: [],
  });
  const subject = module("platform").ref;
  const comparison = (
    id: string,
    key: string,
    value: boolean,
    scope: string[],
    domain: "intent" | "implementation" = "intent",
    status: "confirmed" | "inferred" = "confirmed",
  ) =>
    assertions.saveClaim(project, human, id, {
      ...assertion,
      subject,
      statement: id,
      truthDomain: domain,
      epistemicStatus: status,
      comparison: { key, basis: "pilot", value },
      scope,
      provenance: [{ snapshot: citation.ref, locator: citation.locator }],
    });
  comparison("first", "timeout-policy", true, ["west"]);
  comparison("second", "timeout-policy", false, ["east"]);
  comparison("guess", "timeout-policy", false, ["west"], "intent", "inferred");
  comparison("intent-a", "rotation", true, ["west", "test"]);
  comparison("intent-b", "rotation", false, ["test", "west"]);
  comparison("implementation-a", "buffer", true, ["east"], "implementation");
  comparison("implementation-b", "buffer", false, ["east"], "implementation");
  const detect = createKnowledgeConflictDetector(db);
  const paths = new Map([[subject.id, []]]);
  assert.deepEqual(detect(project, paths, fetchedAt, 10), []);
  assert.deepEqual(detect(project, paths, fetchedAt, 10, ["west"]), []);
  const inspected = detect(project, paths, fetchedAt, 10, ["west", "east", "test"]);
  assert.deepEqual(
    inspected.map(({ conflict }) =>
      conflict?.kind === "incompatible_claim_values" ? conflict.classification : undefined,
    ),
    ["implementation_implementation", "intent_intent"],
  );
});

test("advisory conflict ranking respects sensitivity, availability and exact comparable claim pins", (t) => {
  const { db, source, snapshots, assertions, module, assertion } = fixture();
  t.after(() => db.close());
  const publicSource = snapshots.addSnapshot(project, {
    ...source,
    ref: { ...source.ref, id: "public-claim" },
    permissionScope: [],
  });
  const subject = module("candidate-subject").ref;
  const make = (
    name: string,
    status: "confirmed" | "derived" | "inferred" | "unverified",
    value: boolean,
    key: string,
    scope: string[] = [],
    citation = publicSource,
  ) =>
    assertions.saveClaim(project, human, name, {
      ...assertion,
      subject,
      statement: name,
      truthDomain: "implementation",
      epistemicStatus: status,
      comparison: { key, basis: "current-release", value },
      scope,
      provenance: [{ snapshot: citation.ref, locator: citation.locator }],
    });
  const confirmed = make("confirmed", "confirmed", true, "rotation");
  const derived = make("derived", "derived", false, "rotation");
  const inferred = make("inferred", "inferred", false, "rotation");
  make("unverified", "unverified", false, "rotation");
  make("other-scope", "inferred", false, "rotation", ["west"]);
  make("restricted", "inferred", false, "rotation", [], source);
  const refuted = make("refuted", "inferred", true, "separate");
  const proof = snapshots.linkEvidence(project, {
    schemaVersion: 0,
    ref: { id: "refutation", revision: 1, contentHash: "a".repeat(64) },
    claim: refuted.ref,
    relation: "refutes",
    provenance: { snapshot: publicSource.ref, locator: "test#failure" },
    observedAt: fetchedAt,
    freshness: "current",
  });
  const detect = createKnowledgeConflictDetector(db);
  const rank = createAdvisoryConflictRanker(db);
  const relationshipPath = [{ ...subject, id: "reachable-path" }];
  const paths = new Map([[subject.id, relationshipPath]]);
  assert.deepEqual(detect(project, paths, fetchedAt, 10), []);
  assert.deepEqual(rank("project-2", paths, fetchedAt, { minimumScore: 0, maxCandidates: 20 }), []);
  assert.deepEqual(rank(project, new Map(), fetchedAt, { minimumScore: 0, maxCandidates: 20 }), []);
  const all = rank(project, paths, fetchedAt, {
    minimumScore: 0,
    maxCandidates: 20,
  });
  assert.deepEqual(
    all.map(({ rankScore }) => rankScore),
    [90, 75, 75, 60],
  );
  const [strongest] = all;
  assert.equal(strongest.kind, "incompatible_claim_values");
  assert.deepEqual(strongest.claim, confirmed.ref);
  assert.deepEqual(strongest.conflictingClaim, derived.ref);
  assert.deepEqual(strongest.relationshipPath, relationshipPath);
  assert.deepEqual(strongest.citations, [...confirmed.provenance, ...derived.provenance]);
  assert.ok(
    all.some((entry) => entry.kind === "incompatible_claim_values" && entry.conflictingClaim.id === inferred.ref.id),
  );
  assert.ok(
    all.some(
      (entry) => entry.kind === "claim_refuted_by_evidence" && entry.evidence.contentHash === proof.ref.contentHash,
    ),
  );
  assert.deepEqual(rank(project, paths, fetchedAt, { minimumScore: 0, maxCandidates: 20 }), all);
  assert.deepEqual(rank(project, paths, fetchedAt, { minimumScore: 91, maxCandidates: 20 }), []);
  assert.equal(rank(project, paths, fetchedAt, { minimumScore: 75, maxCandidates: 20 }).length, 3);
  assert.equal(rank(project, paths, fetchedAt, { minimumScore: 75, maxCandidates: 1 })[0].rankScore, 90);
  snapshots.addSnapshot(project, {
    ...publicSource,
    ref: { ...publicSource.ref, revision: 2, contentHash: "b".repeat(64) },
  });
  assert.deepEqual(rank(project, paths, fetchedAt, { minimumScore: 0, maxCandidates: 20 }), []);
});

test("confirmation can refresh stale public provenance but cannot republish restricted history", (t) => {
  const { db, source, snapshots, assertions, module } = fixture();
  t.after(() => db.close());
  const subject = module("claim-subject").ref;
  const initialSource = snapshots.addSnapshot(project, {
    ...source,
    ref: { ...source.ref, id: "open-source" },
    permissionScope: [],
  });
  const input = {
    id: "public-confirmation",
    proposal: {
      schemaVersion: 0 as const,
      subject,
      truthDomain: "intent" as const,
      statement: "The source initially describes an hour",
      provenance: [{ snapshot: initialSource.ref, locator: "policy#timeout" }],
    },
  };
  const first = assertions.confirmVisibleClaim(project, human.id, input);
  const secondSource = snapshots.addSnapshot(project, {
    ...initialSource,
    ref: { ...initialSource.ref, revision: 2, contentHash: "b".repeat(64) },
  });
  const refreshed = assertions.confirmVisibleClaim(project, human.id, {
    ...input,
    reviewed: first.ref,
    proposal: {
      ...input.proposal,
      statement: "The new source describes 45 minutes",
      provenance: [{ snapshot: secondSource.ref, locator: "policy#timeout" }],
    },
  });
  assert.deepEqual(refreshed.supersedes, first.ref);
  snapshots.addSnapshot(project, {
    ...secondSource,
    ref: { ...secondSource.ref, revision: 3, contentHash: "c".repeat(64) },
    permissionScope: ["security"],
  });
  const otherPublic = snapshots.addSnapshot(project, {
    ...initialSource,
    ref: { ...initialSource.ref, id: "other-public-source" },
  });
  assert.throws(
    () =>
      assertions.confirmVisibleClaim(project, human.id, {
        ...input,
        reviewed: refreshed.ref,
        proposal: {
          ...input.proposal,
          statement: "An unqualified public revision",
          provenance: [{ snapshot: otherPublic.ref, locator: "policy#timeout" }],
        },
      }),
    /source is unavailable/,
  );
});
