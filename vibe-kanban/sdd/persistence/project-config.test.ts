import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { compileProjectConfig } from "../application/project-config.ts";
import { initProject } from "../filesystem/init-project.ts";
import type { ProjectConfigBundle } from "../contracts/project-config.ts";
import { createLocalProjectAuthority } from "./local-project-authority.ts";
import { applySddMigrations } from "./migrations.ts";
import { createProjectConfigStore } from "./project-config.ts";
import { writeTransaction } from "./transaction.ts";

function change(
  original: ProjectConfigBundle,
  revision: number,
  edit: (
    definition: ProjectConfigBundle["workflows"][number]["definition"],
  ) => void,
) {
  const manifest = structuredClone(original.manifest);
  manifest.revision = revision;
  const definition = structuredClone(original.workflows[0].definition);
  edit(definition);
  const { bundle } = compileProjectConfig(
    manifest,
    new Map([[manifest.workflows[0].file, definition]]),
  );
  assert.ok(bundle);
  return bundle;
}

test("configuration activation is authorized, auditable, atomic, and preserves pinned revisions", (t) => {
  const root = mkdtempSync(join(tmpdir(), "sdd-project-store-"));
  const db = new DatabaseSync(":memory:");
  t.after(() => {
    db.close();
    rmSync(root, { recursive: true, force: true });
  });
  writeTransaction(db, () => applySddMigrations(db));
  const { bundle: first } = initProject(
    root,
    { id: "project", name: "Test" },
    () => {},
  );
  assert.ok(first);

  const identity = createLocalProjectAuthority(db);
  const unconfigured = { ...first.ref, contentHash: "a".repeat(64) };
  for (const id of ["project", "other"]) {
    identity.putProject({
      id,
      policy: unconfigured,
      configuration: unconfigured,
    });
  }
  for (const id of ["admin", "outsider", "reader"])
    identity.createActor({ id, kind: "human" });
  identity.grantRole("admin", "project", "project_admin");
  identity.grantRole("outsider", "other", "project_admin");
  identity.grantRole("reader", "project", "viewer");

  const repository = createProjectConfigStore(db);
  assert.throws(() => repository.stage("outsider", first), /administrator/);
  assert.throws(() => repository.stage("reader", first), /administrator/);
  assert.throws(
    () => repository.activate("admin", first.ref, unconfigured),
    /staged/,
  );
  assert.equal(repository.getActive("project"), undefined);
  assert.deepEqual(repository.stage("admin", first), first.ref);
  assert.deepEqual(repository.stage("admin", first), first.ref);
  assert.deepEqual(
    repository.activate("admin", first.ref, unconfigured),
    first.ref,
  );
  assert.deepEqual(repository.getActive("project"), first);
  assert.equal(repository.getActive("other"), undefined);

  const tampered = structuredClone(first);
  tampered.manifest.project.name = "Tampered";
  assert.throws(() => repository.stage("admin", tampered), /invalid or.*hash/);
  const reused = change(first, 2, (workflow) => {
    workflow.steps[0].timeoutMs = 1234;
  });
  assert.throws(
    () => repository.stage("admin", reused),
    /workflow revision cannot be reused/,
  );
  const second = change(first, 2, (workflow) => {
    workflow.revision++;
    workflow.steps[0].timeoutMs = 1234;
  });
  repository.stage("admin", second);
  assert.deepEqual(repository.getActive("project")?.ref, first.ref);
  assert.throws(
    () => repository.activate("outsider", second.ref, first.ref),
    /administrator/,
  );
  assert.throws(
    () => repository.activate("admin", second.ref, unconfigured),
    /changed/,
  );

  db.exec(`
    CREATE TRIGGER interrupt_config_audit BEFORE INSERT ON sdd_config_activations
    BEGIN SELECT RAISE(FAIL, 'config audit interrupted'); END;
  `);
  assert.throws(
    () => repository.activate("admin", second.ref, first.ref),
    /audit interrupted/,
  );
  assert.deepEqual(repository.getActive("project")?.ref, first.ref);
  db.exec("DROP TRIGGER interrupt_config_audit");
  repository.activate("admin", second.ref, first.ref);
  assert.deepEqual(repository.getActive("project"), second);
  assert.deepEqual(repository.get(first.ref), first);
  repository.activate("admin", first.ref, second.ref);

  assert.deepEqual(repository.getActive("project")?.ref, first.ref);
  const events = db
    .prepare(
      "SELECT operation, actor_id FROM sdd_config_activations ORDER BY id",
    )
    .all();
  assert.deepEqual(
    events.map(({ operation, actor_id }) => [operation, actor_id]),
    [
      ["activate", "admin"],
      ["activate", "admin"],
      ["rollback", "admin"],
    ],
  );

  const replaceDocument = db.prepare(
    "UPDATE sdd_config_revisions SET document = ? WHERE project_id = ? AND revision = ?",
  );
  replaceDocument.run(
    JSON.stringify(tampered),
    first.ref.id,
    first.ref.revision,
  );
  assert.equal(repository.get(first.ref), undefined);
  assert.equal(repository.getActive("project"), undefined);
  assert.throws(() => repository.stage("admin", first), /invalid or.*hash/);
  assert.throws(
    () => repository.activate("admin", first.ref, first.ref),
    /staged/,
  );
  replaceDocument.run(JSON.stringify(first), first.ref.id, first.ref.revision);
  db.prepare("UPDATE sdd_projects SET policy = ? WHERE id = ?").run(
    JSON.stringify(unconfigured),
    "project",
  );
  assert.equal(repository.getActive("project"), undefined);
  repository.activate("admin", first.ref, first.ref);
  assert.deepEqual(repository.getActive("project"), first);
});
