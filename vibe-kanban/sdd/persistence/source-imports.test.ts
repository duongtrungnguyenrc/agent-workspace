import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { createKnowledgeRetrieval } from "./knowledge-retrieval.ts";
import { createLocalProjectAuthority } from "./local-project-authority.ts";
import { applySddMigrations } from "./migrations.ts";
import { createSourceImports } from "./source-imports.ts";
import { createSourceChanges } from "./source-changes.ts";
import { writeTransaction } from "./transaction.ts";

test("source ingest reconciles identical revisions and applies new permissions to archived copies", (t) => {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  writeTransaction(db, () => applySddMigrations(db));
  const authority = createLocalProjectAuthority(db);
  const ref = { id: "config", revision: 1, contentHash: "a".repeat(64) };
  for (const id of ["pilot", "other"]) {
    authority.putProject({ id, policy: ref, configuration: ref });
  }
  const sources = createSourceImports(db);
  const retrieve = createKnowledgeRetrieval(db);
  const item = {
    provider: "jira-pilot",
    origin: "issue_tracker" as const,
    externalKey: "PILOT-14",
    title: "Reconciliation request",
    text: "Raw summary with Bearer undomesticated-exemplar",
    locator: "https://example.invalid/browse/PILOT-14",
    upstreamRevision: "v1",
    permissionScope: [],
  };
  const first = sources.ingest("pilot", item);
  assert.equal(first.changed, true);
  assert.equal(first.snapshot.ref.revision, 1);
  assert.equal(
    sources.inspect("pilot", first.snapshot.ref)?.text,
    "Raw summary with [REDACTED]",
  );
  assert.equal(sources.inspect("other", first.snapshot.ref), undefined);
  assert.deepEqual(sources.ingest("pilot", item), { ...first, changed: false });
  assert.equal(
    retrieve("pilot", { query: "reconciliation" }).matches.length,
    1,
  );
  assert.equal(
    retrieve("other", { query: "reconciliation" }).matches.length,
    0,
  );

  const restricted = {
    ...item,
    text: "Latest description",
    permissionScope: ["security", "internal"],
  };
  const next = sources.ingest("pilot", restricted);
  assert.equal(next.snapshot.ref.revision, 2);
  assert.deepEqual(
    createSourceChanges(db).list("pilot", "reader", 0).changes,
    [],
  );
  assert.notEqual(next.raw.contentHash, first.raw.contentHash);
  assert.equal(sources.inspect("pilot", first.snapshot.ref), undefined);
  assert.equal(
    sources.inspect("pilot", next.snapshot.ref, ["internal"]),
    undefined,
  );
  assert.deepEqual(
    sources.ingest("pilot", {
      ...restricted,
      permissionScope: ["internal", "security", "internal"],
    }),
    { ...next, changed: false },
  );
  const archived = sources.inspect("pilot", first.snapshot.ref, [
    "security",
    "internal",
  ]);
  assert.equal(archived?.freshness, "stale");
  assert.deepEqual(archived?.snapshot, first.snapshot);
  assert.equal(
    retrieve("pilot", { query: "reconciliation" }).matches.length,
    0,
  );
  assert.equal(
    retrieve("pilot", { query: "reconciliation" }, ["internal", "security"])
      .matches.length,
    1,
  );
  assert.throws(() =>
    sources.ingest("pilot", { ...item, text: "ệ".repeat(60_000) }),
  );
});

test("change attention counts every actionable page and excludes restricted history", (t) => {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  writeTransaction(db, () => applySddMigrations(db));
  const authority = createLocalProjectAuthority(db);
  const project = "triage";
  const ref = { id: project, revision: 1, contentHash: "a".repeat(64) };
  authority.putProject({ id: project, policy: ref, configuration: ref });
  authority.createActor({ id: "reviewer", kind: "human" });
  authority.grantRole("reviewer", project, "approver");
  const sources = createSourceImports(db);
  const changes = createSourceChanges(db);

  for (let index = 0; index < 52; index++) {
    const item = {
      key: `source-${index}`,
      title: "Pilot decision",
      text: "Before",
    };
    sources.manual(project, item);
    sources.manual(project, { ...item, text: "After" });
  }
  const firstPage = changes.list(project, "reviewer", 0, "reviewable");
  assert.equal(firstPage.changes.length, 50);
  assert.equal(firstPage.hasMore, true);
  assert.equal(
    changes.list(project, "reviewer", 50, "reviewable").changes.length,
    2,
  );
  assert.deepEqual(changes.attention(project, "reviewer"), { pending: 52 });

  writeTransaction(db, () =>
    sources.restrictImported(project, "manual", "source-0"),
  );
  assert.deepEqual(changes.attention(project, "reviewer"), { pending: 51 });
  const [visible] = changes.list(project, "reviewer", 0, "reviewable").changes;
  const resolved = changes.resolve(project, "reviewer", visible.id, {
    after: visible.after,
    decision: "dismissed",
    rationale: "No action required for this change",
  });
  assert.equal(resolved.status, "ok");
  assert.deepEqual(changes.attention(project, "reviewer"), { pending: 50 });
  assert.equal(
    changes.list(project, "reviewer", 0, "reviewable").hasMore,
    false,
  );
  assert.equal(
    changes.list(project, "reviewer", 0, "resolved").changes.length,
    1,
  );
});
