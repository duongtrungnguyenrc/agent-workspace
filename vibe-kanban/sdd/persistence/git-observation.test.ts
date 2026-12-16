import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { compileProjectConfig } from "../application/project-config.ts";
import { gitObservation } from "../contracts/git-observation.ts";
import { sourceImportResult } from "../contracts/sources.ts";
import { initProject } from "../filesystem/init-project.ts";
import { provisionLocalSession } from "../filesystem/local-session.ts";
import { createContextDiscovery } from "./context-discovery.ts";
import { createKnowledgeEntityStore } from "./knowledge-entities.ts";
import { createKnowledgeGraph } from "./knowledge-graph.ts";
import { createLocalProjectAuthority } from "./local-project-authority.ts";
import { applySddMigrations } from "./migrations.ts";
import { createProjectConfigStore } from "./project-config.ts";
import { createSourceImports } from "./source-imports.ts";
import { createSourceChanges } from "./source-changes.ts";
import { writeTransaction } from "./transaction.ts";

test("the CLI records verified Git diff observations and replaces stale touches atomically", (t) => {
  const root = mkdtempSync(join(tmpdir(), "sdd-git-observe-"));
  const dbPath = join(root, "workspace.sqlite");
  const db = new DatabaseSync(dbPath);
  t.after(() => {
    db.close();
    rmSync(root, { recursive: true, force: true });
  });
  writeTransaction(db, () => applySddMigrations(db));
  const project = "git-pilot";
  const { bundle: initial } = initProject(
    root,
    { id: project, name: "Git pilot" },
    () => {},
  );
  assert.ok(initial);
  const manifest = initial.manifest;
  manifest.repositories[0].path = "repo";
  manifest.repositories[0].modulePaths = [
    { module: "settlement", path: "src/settlement" },
  ];
  manifest.rules.push({
    id: "review-rule",
    description: "Review settlement changes",
    ticketTypes: ["proposal"],
    severity: "required",
  });
  manifest.invariants.push({
    id: "settlement-invariant",
    statement: "Settlement is verified",
    rules: ["review-rule"],
    scope: { modules: ["settlement"] },
  });
  const { bundle } = compileProjectConfig(
    manifest,
    new Map(
      initial.workflows.map(({ definition }, index) => [
        manifest.workflows[index].file,
        definition,
      ]),
    ),
  );
  assert.ok(bundle);
  const credential = join(root, "session.json");
  const owner = provisionLocalSession(db, project, credential);
  const authority = createLocalProjectAuthority(db);
  const pins = authority.authorize(owner.actorId, project, "policy.configure");
  assert.ok(pins);
  const config = createProjectConfigStore(db);
  config.stage(owner.actorId, bundle);
  config.activate(owner.actorId, bundle.ref, pins.configuration);
  const entities = createKnowledgeEntityStore(db);
  const item = entities.create(project, {
    schemaVersion: 0,
    id: "work-1",
    kind: "work_item",
    name: "Reconcile payouts",
  });
  const module = entities.create(project, {
    schemaVersion: 0,
    id: "settlement",
    kind: "module",
    name: "Settlement",
  });

  const repo = join(root, "repo");
  mkdirSync(join(repo, "src", "settlement"), { recursive: true });
  mkdirSync(join(repo, "src", "settlement-old"), { recursive: true });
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
  const target = "src/settlement/ledger.txt";
  const sibling = "src/settlement-old/ledger.txt";
  for (const path of [target, sibling])
    writeFileSync(join(repo, path), "original");
  git("add", ".");
  git("commit", "-qm", "base");
  const baseCommit = git("rev-parse", "HEAD");
  writeFileSync(join(repo, target), "changed");
  git("commit", "-qam", "touch the current module");

  const input = join(root, "observation.json");
  const observe = (baseCommit: string) => {
    writeFileSync(
      input,
      JSON.stringify({ workItem: item.ref, repository: "main", baseCommit }),
    );
    const response = spawnSync(
      process.execPath,
      [
        fileURLToPath(new URL("../cli.mjs", import.meta.url)),
        "git-observe",
        "--credential-file",
        credential,
        "--input",
        input,
        "--json",
      ],
      {
        cwd: root,
        env: { ...process.env, VIBE_KANBAN_DB: dbPath },
        encoding: "utf8",
      },
    );
    return { status: response.status, body: JSON.parse(response.stdout) };
  };
  const first = observe(baseCommit);
  assert.equal(first.status, 0, JSON.stringify(first.body));
  const initialObservation = gitObservation.parse(first.body.observation);
  const recorded = sourceImportResult.parse(first.body.source);
  assert.equal(initialObservation.commit, git("rev-parse", "HEAD"));
  assert.deepEqual(initialObservation.modules, [
    { ref: module.ref, paths: [target] },
  ]);
  assert.equal(recorded.changed, true);
  const graph = createKnowledgeGraph(db);
  const touches = () =>
    graph.traverse(project, { start: item.ref.id, predicates: ["touches"] })
      .matches;
  assert.deepEqual(
    touches()
      .map(({ relationship }) => relationship.object.id)
      .sort(),
    ["main", "settlement"],
  );
  assert.ok(
    touches().every(
      ({ relationship }) =>
        relationship.truthDomain === "implementation" &&
        relationship.epistemicStatus === "derived" &&
        relationship.provenance[0].snapshot.contentHash ===
          recorded.snapshot.ref.contentHash,
    ),
  );
  const context = createContextDiscovery(db).compile(
    project,
    item.ref,
    bundle.ref,
  );
  assert.equal(context.invariantMatrix?.[0]?.applicability, "applicable");
  const repeated = observe(baseCommit);
  assert.equal(repeated.status, 0, JSON.stringify(repeated.body));
  assert.deepEqual(repeated.body.touches, first.body.touches);
  assert.equal(repeated.body.source.changed, false);

  const nextBase = initialObservation.commit;
  writeFileSync(join(repo, sibling), "dirty working copy");
  assert.match(observe(nextBase).body.error.message, /clean Git worktree/);
  assert.equal(touches().length, 2);
  git("commit", "-qam", "touch the sibling path");
  db.exec(`
    CREATE TRIGGER abort_git_observations BEFORE INSERT ON sdd_knowledge_assertions
    BEGIN SELECT RAISE(ABORT, 'observation rejected'); END
  `);
  assert.match(observe(nextBase).body.error.message, /observation rejected/);
  const sources = createSourceImports(db);
  assert.equal(
    sources.inspect(project, recorded.snapshot.ref)?.freshness,
    "current",
  );
  assert.equal(touches().length, 2);
  db.exec("DROP TRIGGER abort_git_observations");

  const next = observe(nextBase);
  assert.equal(next.status, 0, JSON.stringify(next.body));
  assert.deepEqual(next.body.observation.paths, [sibling]);
  assert.deepEqual(next.body.observation.modules, []);
  assert.equal(next.body.source.snapshot.ref.revision, 2);
  const [change] = createSourceChanges(db).list(
    project,
    owner.actorId,
    0,
  ).changes;
  assert.deepEqual(change.before, recorded.snapshot.ref);
  assert.deepEqual(change.after, next.body.source.snapshot.ref);
  assert.ok(
    change.impacts.some(
      (impact) => impact.kind === "entity" && impact.ref.id === item.ref.id,
    ),
  );
  assert.equal(
    sources.inspect(project, recorded.snapshot.ref)?.freshness,
    "stale",
  );
  assert.deepEqual(
    touches().map(({ relationship }) => relationship.object.id),
    ["main"],
  );
});
