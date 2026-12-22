import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { openWorkspaceDatabase } from "../../../sdd/persistence/workspace-database.ts";
import { createKnowledgeEntityStore } from "../../../sdd/persistence/knowledge-entities.ts";
import { createKnowledgeAssertionStore } from "../../../sdd/persistence/knowledge-assertions.ts";
import { createKnowledgeGraph } from "../../../sdd/persistence/knowledge-graph.ts";
import { createKnowledgeRetrieval } from "../../../sdd/persistence/knowledge-retrieval.ts";
import { createSourceImports } from "../../../sdd/persistence/source-imports.ts";
import { compileProjectConfig } from "../../../sdd/application/project-config.ts";
import { initProject } from "../../../sdd/filesystem/init-project.ts";
import { createContextDiscovery } from "../../../sdd/persistence/context-discovery.ts";
import { createProjectConfigStore } from "../../../sdd/persistence/project-config.ts";
import { fitMcpPayload } from "../../../sdd/interfaces/mcp-payload.ts";

function setupProject(db: ReturnType<typeof openWorkspaceDatabase>, project: string) {
  const dummyRef = JSON.stringify({ id: project, revision: 1, contentHash: "a".repeat(64) });
  db.prepare("INSERT INTO sdd_projects(id, policy, configuration) VALUES (?, ?, ?)").run(project, dummyRef, dummyRef);
  db.prepare("INSERT INTO sdd_local_actors(id, kind) VALUES (?, 'human')").run(`${project}:human:admin`);
  db.prepare("INSERT INTO sdd_local_actors(id, kind) VALUES (?, 'agent')").run(`${project}:agent:bot`);
  for (const role of ["developer", "approver", "project_admin"]) {
    db.prepare("INSERT INTO sdd_project_memberships(project_id, actor_id, role) VALUES (?, ?, ?)").run(
      project,
      `${project}:human:admin`,
      role,
    );
  }
  db.prepare("INSERT INTO sdd_project_memberships(project_id, actor_id, role) VALUES (?, ?, 'developer')").run(
    project,
    `${project}:agent:bot`,
  );
  return {
    human: { id: `${project}:human:admin`, kind: "human" as const },
    agent: {
      id: `${project}:agent:bot`,
      kind: "agent" as const,
      credentialId: "cred-1",
      actions: ["project.read" as const, "proposal.prepare" as const],
    },
  };
}

test("Slice 3 + Slice 4: source_text FTS, relaxedMatch, TraversalPolicy, historical ContextBundle, fitMcpPayload, and inferred write-back", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "sdd-kg-upgrades-"));
  const db = openWorkspaceDatabase(join(dir, "workspace.sqlite"));
  t.after(() => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const project = "atlas";
  const actors = setupProject(db, project);
  const sources = createSourceImports(db);
  const entities = createKnowledgeEntityStore(db);
  const assertions = createKnowledgeAssertionStore(db);
  const graph = createKnowledgeGraph(db);
  const retrieve = createKnowledgeRetrieval(db);
  const configs = createProjectConfigStore(db);
  const discovery = createContextDiscovery(db);

  // Import source text containing a term NOT in title or locator.
  const src = sources.manual(project, {
    key: "arch-doc",
    title: "Architecture",
    text: "All webhook handlers must enforce cryptographic signature verification.",
  });

  // FTS5 now indexes sdd_source_imports.source_text.
  const textHit = retrieve(project, { query: "cryptographic", recordType: "source" });
  assert.ok(textHit.matches.some((m) => m.record.type === "source" && m.record.source.ref.id === src.snapshot.ref.id));

  // matchMode: "all" stays strictly AND when 0 exact-all hits exist.
  const strictMiss = retrieve(project, { query: "cryptographic nonexistenttoken", matchMode: "all" });
  assert.equal(strictMiss.matches.length, 0);
  assert.equal(strictMiss.relaxedMatch, undefined);

  // matchMode: "auto" falls back to "any" with relaxedMatch: true when 0 exact-all hits exist.
  const relaxed = retrieve(project, { query: "cryptographic nonexistenttoken", matchMode: "auto" });
  assert.equal(relaxed.relaxedMatch, true);
  assert.ok(relaxed.matches.length >= 1);

  // Hyphenated single-identifier queries must not relax into partial-token OR matches even in "auto" mode.
  const slugMiss = retrieve(project, { query: "cryptographic-nonexistent-v9", matchMode: "auto" });
  assert.equal(slugMiss.matches.length, 0);
  assert.equal(slugMiss.relaxedMatch, undefined);

  // Create entities & bidirectional + supersedes edges.
  const req = entities.create(project, {
    schemaVersion: 0,
    id: "req-webhook",
    kind: "requirement",
    name: "Webhook Security",
    sources: [src.snapshot.ref],
  });
  const mod = entities.create(project, {
    schemaVersion: 0,
    id: "mod-webhook",
    kind: "module",
    name: "Webhook Handler",
    sources: [src.snapshot.ref],
  });
  const workItem = entities.create(project, {
    schemaVersion: 0,
    id: "wi-webhook",
    kind: "work_item",
    name: "Harden Webhooks",
    sources: [src.snapshot.ref],
  });
  const oldDec = entities.create(project, {
    schemaVersion: 0,
    id: "dec-old",
    kind: "decision",
    name: "Legacy HMAC",
    sources: [src.snapshot.ref],
  });
  const newDec = entities.create(project, {
    schemaVersion: 0,
    id: "dec-new",
    kind: "decision",
    name: "Ed25519 Signatures",
    sources: [src.snapshot.ref],
  });

  const cite = [{ snapshot: src.snapshot.ref, locator: "file:arch-doc" }];
  assertions.saveRelationship(project, actors.human, "link-wi-req", {
    schemaVersion: 0,
    subject: workItem.ref,
    object: req.ref,
    predicate: "relates_to",
    truthDomain: "intent",
    epistemicStatus: "confirmed",
    lifecycle: "active",
    freshness: "current",
    origin: "explicit",
    scope: [],
    provenance: cite,
  });
  // Incoming edge: mod-webhook --implements--> req-webhook.
  assertions.saveRelationship(project, actors.human, "link-mod-req", {
    schemaVersion: 0,
    subject: mod.ref,
    object: req.ref,
    predicate: "implements",
    truthDomain: "implementation",
    epistemicStatus: "confirmed",
    lifecycle: "active",
    freshness: "current",
    origin: "explicit",
    scope: [],
    provenance: cite,
  });
  // Supersedes edge: newDec --supersedes--> oldDec (populates bundle.historical).
  assertions.saveRelationship(project, actors.human, "link-wi-newdec", {
    schemaVersion: 0,
    subject: workItem.ref,
    object: newDec.ref,
    predicate: "constrained_by",
    truthDomain: "intent",
    epistemicStatus: "confirmed",
    lifecycle: "active",
    freshness: "current",
    origin: "explicit",
    scope: [],
    provenance: cite,
  });
  assertions.saveRelationship(project, actors.human, "link-supersede", {
    schemaVersion: 0,
    subject: newDec.ref,
    object: oldDec.ref,
    predicate: "supersedes",
    truthDomain: "intent",
    epistemicStatus: "confirmed",
    lifecycle: "active",
    freshness: "current",
    origin: "explicit",
    scope: [],
    provenance: cite,
  });
  // Confirmed claim on non-decision entity (requirement).
  assertions.confirmVisibleClaim(project, actors.human.id, {
    id: "claim-req-replay",
    proposal: {
      schemaVersion: 0,
      subject: req.ref,
      statement: "Reject webhooks older than 5 minutes.",
      truthDomain: "intent",
      provenance: cite,
    },
  });

  // TraversePolicy finds incoming `implements` edge from req-webhook.
  const policyResult = graph.traversePolicy(project, req.ref.id, {
    outgoingPredicates: ["depends_on"],
    incomingPredicates: ["implements"],
    maxDepth: 2,
    maxNodes: 20,
    includeInferred: false,
  });
  assert.ok(policyResult.matches.some((m) => m.relationship.ref.id === "link-mod-req" && m.direction === "incoming"));

  // ContextBundle populates historical, non-decision claims, and inline summaries!
  const projectDir = join(dir, "proj");
  mkdirSync(projectDir, { recursive: true });
  const { bundle: firstBundle } = initProject(projectDir, { id: project, name: "Atlas" }, () => {});
  assert.ok(firstBundle);
  const manifest = structuredClone(firstBundle.manifest);
  manifest.retrieval = { maxDepth: 4, maxResults: 50, includeInferred: true };
  const compiled = compileProjectConfig(
    manifest,
    new Map(firstBundle.workflows.map(({ definition }, i) => [manifest.workflows[i].file, definition])),
  );
  assert.ok(compiled.bundle);
  configs.stage(actors.human.id, compiled.bundle);
  const configRef = compiled.bundle.ref;
  const bundle = discovery.compile(project, workItem.ref, configRef);
  assert.ok(bundle.historical.some((e) => e.ref.id === "link-supersede" && e.selectionReason === "historical"));
  assert.ok(
    bundle.relevant.some((e) => e.ref.id === "claim-req-replay" && e.summary?.statement?.includes("5 minutes")),
  );
  assert.ok(bundle.mandatory.some((e) => e.summary?.name === "Ed25519 Signatures"));

  // Agent write-back: proposeVisibleClaim deduplicates idempotently and stays `inferred`.
  const proposed1 = assertions.proposeVisibleClaim(project, actors.human, {
    subject: req.ref,
    statement: "Verify timestamp header before signature",
    truthDomain: "implementation",
    provenance: cite,
  });
  const proposed2 = assertions.proposeVisibleClaim(project, actors.human, {
    subject: req.ref,
    statement: "Verify   timestamp header before signature",
    truthDomain: "implementation",
    provenance: cite,
  });
  assert.equal(proposed1.epistemicStatus, "inferred");
  assert.equal(proposed1.ref.id, proposed2.ref.id);
  assert.equal(proposed1.ref.revision, proposed2.ref.revision);

  const proposals = assertions.listInferredProposals(project);
  assert.equal(proposals.proposals.length, 1);

  // Human resolves proposal to `confirmed`.
  const resolved = assertions.resolveInferredProposal(project, actors.human.id, {
    reviewed: proposed1.ref,
    decision: "confirm",
  });
  assert.equal(resolved.kind, "claim");
  if (resolved.kind === "claim") assert.equal(resolved.claim.epistemicStatus, "confirmed");
  assert.equal(assertions.listInferredProposals(project).proposals.length, 0);

  // fitMcpPayload gracefully trims oversized `matches` instead of throwing.
  const oversized = {
    nextOffset: null,
    matches: Array.from({ length: 100 }, (_, i) => ({ id: i, text: "x".repeat(1200) })),
  };
  const fitted = JSON.parse(fitMcpPayload(oversized, 8 * 1024));
  assert.equal(fitted.truncated, true);
  assert.ok(fitted.matches.length < 100);
  assert.ok(Buffer.byteLength(JSON.stringify(fitted), "utf8") <= 8 * 1024);
});
