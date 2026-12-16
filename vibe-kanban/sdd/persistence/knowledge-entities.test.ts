import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import {
  knowledgeRelationship,
  relationshipProblem,
} from "../application/knowledge-rules.ts";
import { createKnowledgeEntityStore } from "./knowledge-entities.ts";
import { createLocalProjectAuthority } from "./local-project-authority.ts";
import { applySddMigrations } from "./migrations.ts";
import { writeTransaction } from "./transaction.ts";

function fixture() {
  const db = new DatabaseSync(":memory:");
  writeTransaction(db, () => applySddMigrations(db));
  const authority = createLocalProjectAuthority(db);
  const policy = { id: "policy-1", revision: 1, contentHash: "a".repeat(64) };
  const configuration = { ...policy, id: "config-1" };
  for (const id of ["north", "south"])
    authority.putProject({ id, policy, configuration });
  return { db, entities: createKnowledgeEntityStore(db) };
}

test("knowledge entities retain the exact historical revision within their project", (t) => {
  const { db, entities } = fixture();
  t.after(() => db.close());
  const input = {
    schemaVersion: 0,
    id: "decision-1",
    kind: "decision",
    name: "Original",
  } as const;
  const initial = entities.create("north", input);
  assert.throws(() => entities.create("north", input), /UNIQUE/);
  assert.equal(entities.get("south", initial.ref.id), undefined);
  const other = entities.create("south", {
    ...input,
    name: "Separate project",
  });
  assert.equal(entities.getRevision("south", initial.ref), undefined);
  assert.deepEqual(entities.get("south", initial.ref.id), other);
  const revised = entities.revise("north", initial.ref, { name: "Revised" });
  assert.equal(revised?.ref.revision, 2);
  assert.notEqual(revised?.ref.contentHash, initial.ref.contentHash);
  assert.deepEqual(entities.getRevision("north", initial.ref), initial);
  assert.deepEqual(entities.get("north", initial.ref.id), revised);
  assert.deepEqual(entities.search("north", { query: "ORIGINAL" }), []);
  assert.deepEqual(
    entities.search("north", { query: "REVISED", kind: "decision" }),
    [revised],
  );
  assert.deepEqual(
    entities.search("north", { query: "REVISED", kind: "requirement" }),
    [],
  );
  assert.deepEqual(entities.search("south", { query: "REVISED" }), []);
  assert.equal(
    entities.revise("north", initial.ref, { name: "Stale edit" }),
    undefined,
  );
  assert.throws(() => entities.create("unknown", input), /FOREIGN KEY/);
});

test("relationship rules enforce typed endpoints, scope, confirmation, and dependency cycles", (t) => {
  const { db, entities } = fixture();
  t.after(() => db.close());
  const add = (id: string, kind: "module" | "invariant") => ({
    projectId: "north",
    entity: entities.create("north", { schemaVersion: 0, id, name: id, kind }),
  });
  const source = add("module-a", "module");
  const target = add("module-b", "module");
  const invariant = add("invariant-1", "invariant");
  const link = knowledgeRelationship.parse({
    schemaVersion: 0,
    ref: { ...source.entity.ref, id: "depends-1" },
    subject: source.entity.ref,
    object: target.entity.ref,
    predicate: "depends_on",
    truthDomain: "implementation",
    epistemicStatus: "confirmed",
    lifecycle: "active",
    freshness: "current",
    scope: [],
    origin: "ai_inferred",
    provenance: [
      {
        snapshot: { ...source.entity.ref, id: "snapshot-1" },
        locator: "repo:module-a",
      },
    ],
  });

  const human = { kind: "human" } as const;
  const machine = { kind: "agent" } as const;
  const noEdges = () => [];
  const dependencies = new Map([
    ["module-b", ["module-c"]],
    ["module-c", ["module-a"]],
  ]);
  assert.match(
    String(
      relationshipProblem(
        "north",
        link,
        source,
        target,
        machine,
        true,
        noEdges,
      ),
    ),
    /authorized human/,
  );
  assert.match(
    String(
      relationshipProblem("north", link, source, target, human, false, noEdges),
    ),
    /authorized human/,
  );
  assert.match(
    String(
      relationshipProblem(
        "north",
        link,
        source,
        { ...target, projectId: "south" },
        human,
        true,
        noEdges,
      ),
    ),
    /same project/,
  );
  assert.match(
    String(
      relationshipProblem(
        "north",
        link,
        source,
        invariant,
        human,
        true,
        noEdges,
      ),
    ),
    /pinned entity revisions/,
  );
  assert.match(
    String(
      relationshipProblem(
        "north",
        { ...link, object: invariant.entity.ref },
        source,
        invariant,
        human,
        true,
        noEdges,
      ),
    ),
    /endpoint types/,
  );
  assert.match(
    String(
      relationshipProblem(
        "north",
        link,
        source,
        target,
        human,
        true,
        (id) => dependencies.get(id) ?? [],
      ),
    ),
    /cycle/,
  );
  assert.equal(
    relationshipProblem("north", link, source, target, human, true, noEdges),
    undefined,
  );
  assert.equal(
    relationshipProblem(
      "north",
      { ...link, epistemicStatus: "inferred" },
      source,
      target,
      machine,
      false,
      noEdges,
    ),
    undefined,
  );
});
