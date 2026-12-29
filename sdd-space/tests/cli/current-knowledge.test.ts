import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { openWorkspaceDatabase } from "../../sdd/persistence/workspace-database.ts";
import * as tickets from "../../tickets/application/ticket-service.mjs";

function fixture(path = ":memory:") {
  const db = openWorkspaceDatabase(path);
  const group = tickets.createTicket(db, { type: "group", title: "Site" });
  const feature = tickets.createTicket(db, { type: "feature", title: "Magazine", parent_id: group.id });
  const create = (title: string, raw_requirement: string) =>
    tickets.createTicket(db, {
      type: "decision",
      title,
      raw_requirement,
      source_snapshot: raw_requirement,
      parent_id: feature.id,
    });
  const layout = create("Layout", "Navy");
  const latest = tickets.updateTicket(db, layout.id, { raw_requirement: "Paper", revision_reason: "Brand change" });
  const link = (a: typeof layout, b: typeof layout, link_type: string) =>
    tickets.linkRevision(db, a.id, {
      from_revision_id: a.knowledge_revisions[0].revision_id,
      to_revision_id: b.knowledge_revisions[0].revision_id,
      link_type,
    });
  link(latest, layout, "supersedes");
  const query = (query: string, cursor?: string) =>
    tickets.ticketKnowledgeSearch(db, feature.id, { query, view: "current", max_bytes: 4096, cursor });
  return { db, feature, create, layout, latest, query, link };
}

test("current knowledge excludes stale provenance and paginates without breaking Unicode", (t) => {
  const { db, create, query, latest } = fixture();
  t.after(() => db.close());
  assert.deepEqual(query("navy").heads, []);
  assert.deepEqual(
    query("layout").heads.map((r: any) => r.revision_id),
    [latest.knowledge_revisions[0].revision_id],
  );
  const body = "Kiểm tra 📦".repeat(1100);
  create("Verylong", body);
  let page = query("Verylong");
  const cursor = page.cursor;
  let text = "";
  for (let i = 0; i < 50; i++) {
    assert.ok(Buffer.byteLength(JSON.stringify(page)) <= 4096);
    assert.ok(page.heads[0].excerpt.isWellFormed());
    text += page.heads[0].excerpt;
    if (!page.cursor) break;
    page = query("Verylong", page.cursor);
  }
  assert.equal(text, body);
  assert.throws(() => query("layout", cursor), /cursor/i);
  create("Other", "Changed");
  assert.throws(() => query("Verylong", cursor), /cursor/i);
});

test("empty search keeps conflicts and an agent supersedes edge cannot clear them", (t) => {
  const { db, create, latest, query, link } = fixture();
  t.after(() => db.close());
  const other = create("Carousel", "Slide");
  link(other, latest, "contradicts");
  link(latest, other, "supersedes");
  assert.equal(query("zzznomatch").check.state, "blocked");
  assert.equal(tickets.ticketGraph(db, latest.id).unresolved_contradiction_count, 1);
});

test("managed progress, assignment and direct writes fail closed across a second connection", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "sdd-conflict-"));
  const path = join(dir, "db");
  const { db, feature, create, latest } = fixture(path);
  const writer = openWorkspaceDatabase(path);
  t.after(() => {
    writer.close();
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const task = tickets.createTicket(db, { title: "Ship", parent_id: feature.id, type: "task" });
  db.prepare(
    "INSERT INTO ticket_events(ticket_id,type,payload,actor,created_at) VALUES(?, 'ticket.runtime_work_enrolled','{}','runtime',CURRENT_TIMESTAMP)",
  ).run(task.id);
  const alternate = create("Other", "Grid");
  tickets.linkRevision(writer, latest.id, {
    from_revision_id: latest.knowledge_revisions[0].revision_id,
    to_revision_id: alternate.knowledge_revisions[0].revision_id,
    link_type: "contradicts",
  });
  for (const write of [
    () => tickets.updateProgress(db, task.id, { percent: 100 }),
    () => tickets.progressLog(db, task.id, { description: "Skip", percent: 100 }),
    () => tickets.updateTicket(db, task.id, { progress_percent: 100 }),
    () => tickets.approve(db, task.id),
    () => tickets.transition(db, task.id, "cancelled"),
    () => tickets.moveAgentTicket(db, task.id, "closed", {}),
    () => tickets.moveTicket(db, task.id, "in_review", {}),
    () => tickets.moveTicket(db, task.id, "in_progress", {}),
  ])
    assert.throws(write, /conflict/i);
  assert.throws(() => tickets.start(db, task.id), /conflict/i);
  assert.equal(tickets.ticketWithGuidance(db, task.id).progress_percent, task.progress_percent);
  assert.doesNotThrow(() => tickets.progressLog(db, task.id, { description: "Blocked" }));
});

test("cross-feature dependencies keep hidden conflicts, replacement cycles fail closed", (t) => {
  const { db, feature, create, latest, query, link } = fixture();
  t.after(() => db.close());
  const group = tickets.createTicket(db, { type: "group", title: "Cross" });
  const foreign = tickets.createTicket(db, { type: "feature", parent_id: group.id, title: "Linked" });
  const dep = tickets.createTicket(db, { type: "decision", parent_id: foreign.id, title: "Depends" });
  const alt = tickets.createTicket(db, { type: "decision", parent_id: foreign.id, title: "Opposite" });
  link(latest, dep, "derived_from");
  link(dep, alt, "contradicts");
  assert.equal(query("layout").check.open, 1);
  const other = create("Other", "Grid");
  link(other, latest, "supersedes");
  link(latest, other, "supersedes");
  assert.equal(query("layout").check.state, "incomplete");
});

test("matching structured conditions disagree even without explicit revision links", (t) => {
  const { db, create, query } = fixture();
  t.after(() => db.close());
  const rule = (min: number, max: number, value: number) =>
    "SDD constraint " + JSON.stringify({ subject: "grid", attribute: "columns", unit: "count", min, max, value });
  create("Mobile", rule(0, 959, 1));
  create("Desktop", rule(960, 2000, 3));
  assert.equal(query("zzzz").check.state, "clear");
  create("Tablet", rule(800, 1050, 2));
  assert.equal(query("zzzz").check.state, "needs_review");
  assert.equal(query("zzzz").check.issues.length, 2);
});

test("a proposed replacement alone cannot hide an active requirement", (t) => {
  const { db, create, latest, link, query } = fixture();
  t.after(() => db.close());
  const other = create("Alternative", "Another policy");
  link(other, latest, "supersedes");
  assert.equal(query("paper").heads.length, 1);
  assert.equal(query("paper").check.state, "needs_review");
});

test("compact brief and search retain current decisions ahead of repeated backlog titles", (t) => {
  const { db, feature, latest, create } = fixture();
  t.after(() => db.close());
  for (let i = 0; i < 6; i++)
    tickets.createTicket(db, {
      title: "Paper graphics " + i,
      type: "requirement",
      parent_id: feature.id,
      raw_requirement: "Deferred",
    });
  const info = tickets.ticketKnowledgeSearch(db, feature.id, { query: "paper graphics", view: "current", limit: 1 });
  assert.equal(info.heads[0].id, latest.id);
  const brief = tickets.ticketBrief(db, feature.id, { view: "current" });
  assert.equal(brief.check.state, "clear");
  assert.doesNotMatch(JSON.stringify(brief), /Navy/);
});

test("other metadata cannot move a managed task away from an open conflict", (t) => {
  const { db, feature, create, latest, link } = fixture();
  t.after(() => db.close());
  const task = tickets.createTicket(db, { title: "Delivery", parent_id: feature.id, type: "task" });
  db.prepare(
    "INSERT INTO ticket_events(ticket_id,type,payload,actor,created_at) VALUES(?, 'ticket.runtime_work_enrolled','{}','runtime',CURRENT_TIMESTAMP)",
  ).run(task.id);
  link(latest, create("Other", "Opposite"), "contradicts");
  for (const args of [{ parent_id: "" }, { pr_status: "merged" }, { head_commit: "abc" }])
    assert.throws(() => tickets.updateTicket(db, task.id, args), /conflict/i);
});

test("stale exact edges require comparison with the current endpoints", async (t) => {
  const { conflictContext, assessConflict, resolveConflict } =
    await import("../../sdd/runtime/context/conflict-check.mjs");
  const { db, create, latest, link, query, feature } = fixture();
  t.after(() => db.close());
  const other = create("Other", "Details ".repeat(1200));
  link(latest, other, "contradicts");
  const key = query("layout").next.arguments;
  const page = conflictContext(db, feature.id, key);
  assert.ok(page.next_offset > 0);
  assert.throws(() => conflictContext(db, feature.id, { ...key, offset: page.next_offset + 1 }), /offset/);
  assert.throws(() => assessConflict(db, feature.id, { ...key, impact: "This is incomplete" }), /Incomplete/);
  tickets.updateTicket(db, other.id, { raw_requirement: "Revised", revision_reason: "changed" });
  assert.throws(() => conflictContext(db, feature.id, key), /Stale/);
  const fresh = query("layout").next.arguments;
  const head = conflictContext(db, feature.id, fresh);
  assert.notDeepEqual(head.endpoints, head.heads);
  let offset = head.next_offset;
  while (offset !== null) offset = conflictContext(db, feature.id, { ...fresh, offset }).next_offset;
  assessConflict(db, feature.id, { ...fresh, impact: "Conflicting policy on carousel" });
  const decision = { ...fresh, reason: "Prefer original layout", winner: latest.knowledge_revisions[0].revision_id };
  assert.throws(() => resolveConflict(db, feature.id, { ...decision, actor: "user" }), /local user/);
  resolveConflict(db, feature.id, decision);
  assert.equal(query("layout").check.state, "clear");
  tickets.updateTicket(db, other.id, { raw_requirement: "Changed again", revision_reason: "change" });
  assert.equal(query("layout").check.state, "blocked");
});

test("equal ticket numbers in distinct workspaces never share a continuation", (t) => {
  const a = fixture(),
    b = fixture();
  t.after(() => {
    a.db.close();
    b.db.close();
  });
  for (const f of [a, b]) f.create("Identical", "abcdef".repeat(1000));
  assert.throws(() => b.query("Identical", a.query("Identical").cursor), /cursor/);
});

test("an unapproved task edit keeps a reference to the prior approval", (t) => {
  const { db, feature } = fixture();
  t.after(() => db.close());
  const task = tickets.createTicket(db, {
    type: "task",
    parent_id: feature.id,
    title: "Implement layout",
    specification: "Paper",
    execution_plan: "- [ ] Layout",
  });
  tickets.approve(db, task.id);
  tickets.updateTicket(db, task.id, { specification: "Change to Navy", revision_reason: "Proposal" });
  const result = tickets.ticketKnowledgeSearch(db, task.id, { view: "current", query: "Implement layout" });
  assert.equal(result.heads[0].approval_required, true);
  assert.equal(result.heads[0].approved_revision_id, task.knowledge_revisions[0].revision_id);
});

test("completed conflict evidence can be read again after session recovery", async (t) => {
  const { conflictContext } = await import("../../sdd/runtime/context/conflict-check.mjs");
  const { db, feature, create, latest, link, query } = fixture();
  t.after(() => db.close());
  link(latest, create("Long", "Details ".repeat(1100)), "contradicts");
  const key = query("layout").next.arguments;
  for (let i = 0; i < 2; i++) {
    let offset = 0;
    do {
      offset = conflictContext(db, feature.id, { ...key, offset }).next_offset;
    } while (offset !== null);
  }
});

test("a losing task cannot continue as if it had won", async (t) => {
  const { conflictContext, assessConflict, resolveConflict } =
    await import("../../sdd/runtime/context/conflict-check.mjs");
  const { db, feature, latest, link } = fixture();
  t.after(() => db.close());
  const task = tickets.createTicket(db, { title: "Ship", parent_id: feature.id, type: "task" });
  link(latest, task, "contradicts");
  const search = () => tickets.ticketKnowledgeSearch(db, task.id, { view: "current", query: "layout" });
  const key = search().next.arguments;
  conflictContext(db, task.id, key);
  assessConflict(db, task.id, { ...key, impact: "Task violates layout" });
  resolveConflict(db, task.id, {
    ...key,
    winner: latest.knowledge_revisions[0].revision_id,
    reason: "Keep layout and retire task",
  });
  assert.equal(search().check.state, "needs_review");
});

test("explicit task prompt directs the agent to the hidden conflict before planning", async (t) => {
  const { graphPromptContext } = await import("../../sdd/runtime/agent-runtime.mjs");
  const { db, feature, latest, create, link } = fixture();
  t.after(() => db.close());
  const task = tickets.createTicket(db, { title: "Ship", parent_id: feature.id, type: "task" });
  link(latest, create("Other", "Carousel"), "contradicts");
  const result = graphPromptContext(db, "Implement SDD-" + task.id);
  assert.equal(result.decision.action, "resolve-conflict");
  assert.equal(result.next.tool, "ticket_conflict_context");
  assert.deepEqual(result.next, tickets.ticketKnowledgeSearch(db, task.id, { view: "current", query: "nothing" }).next);
});

test("editing the managed task input cannot evade a conflict by creating a new revision", (t) => {
  const { db, feature, latest, create, link } = fixture();
  t.after(() => db.close());
  const task = tickets.createTicket(db, { title: "Ship", parent_id: feature.id, type: "task" });
  db.prepare(
    "INSERT INTO ticket_events(ticket_id,type,payload,actor,created_at) VALUES(?, 'ticket.runtime_work_enrolled','{}','runtime',CURRENT_TIMESTAMP)",
  ).run(task.id);
  link(latest, create("Other", "Carousel"), "contradicts");
  assert.throws(() => tickets.updateTicket(db, task.id, { raw_requirement: "Overwrite task scope" }), /conflict/i);
  assert.equal(tickets.ticketWithGuidance(db, task.id).raw_requirement, task.raw_requirement);
});

test("a clear managed draft can capture requirements before any proposal exists", async (t) => {
  const { graphPromptContext } = await import("../../sdd/runtime/agent-runtime.mjs");
  const { db, feature } = fixture();
  t.after(() => db.close());
  const task = tickets.createTicket(db, { title: "Ship", parent_id: feature.id, type: "task" });
  graphPromptContext(db, "Implement SDD-" + task.id);
  assert.equal(
    tickets.updateTicket(db, task.id, { raw_requirement: "Collect input" }).raw_requirement,
    "Collect input",
  );
});
