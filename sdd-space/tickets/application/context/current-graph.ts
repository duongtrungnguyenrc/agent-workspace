import { constraintIssues } from "./constraint-overlap.ts";
import type { DatabaseSync } from "node:sqlite";
import { hashJson } from "../../../sdd/application/content-hash.ts";

type Head = {
  approved_revision_id: number | null;
  approval_required: number;
  field: string;
  id: number;
  revision_id: number;
  revision: number;
  type: string;
  title: string;
  body: string;
  parent_id: number | null;
};
type Edge = { id: number; link_type: string; a: number; b: number; source: number; target: number };

// Traverse metadata first. History bodies are only needed for explicit investigation.
export function currentGraph(db: DatabaseSync, id: number) {
  const ancestry = db
    .prepare(
      `
    WITH RECURSIVE parents(id,parent_id,type) AS (
      SELECT id,parent_id,type FROM tickets WHERE id=?
      UNION SELECT t.id,t.parent_id,t.type FROM tickets t JOIN parents p ON t.id=p.parent_id
    ) SELECT * FROM parents`,
    )
    .all(id);
  const feature = ancestry.find((r) => r.type === "feature")?.id;
  const scope = new Set(
    db
      .prepare(
        `
    WITH RECURSIVE branch(id) AS (SELECT id FROM tickets WHERE id=?
    UNION SELECT t.id FROM tickets t JOIN branch b ON t.parent_id=b.id)
    SELECT id FROM branch`,
      )
      .all(feature ?? id)
      .map((r) => Number(r.id)),
  );
  for (const row of ancestry) scope.add(Number(row.id));
  const edges = new Map<number, Edge>();
  const incident = db.prepare(`
    WITH refs AS (SELECT id FROM ticket_knowledge_revisions WHERE ticket_id IN (SELECT value FROM json_each(?))),
    related AS (SELECT id FROM ticket_revision_links WHERE from_revision_id IN refs
      UNION SELECT id FROM ticket_revision_links WHERE to_revision_id IN refs)
    SELECT l.id,l.link_type,a.ticket_id a,b.ticket_id b,a.id source,b.id target FROM related r
    JOIN ticket_revision_links l ON r.id=l.id
    JOIN ticket_knowledge_revisions a ON l.from_revision_id=a.id
    JOIN ticket_knowledge_revisions b ON l.to_revision_id=b.id`);
  let pending = [...scope];
  let incomplete = !ancestry.length;
  for (let depth = 0; pending.length; depth++) {
    if (depth >= 64 || scope.size > 10000) {
      incomplete = true;
      break;
    }
    const rows = incident.all(JSON.stringify(pending)) as Edge[];
    pending = [];
    for (const edge of rows) {
      edges.set(edge.id, edge);
      if (edge.link_type === "relates_to") continue;
      for (const n of [edge.a, edge.b])
        if (!scope.has(n)) {
          scope.add(n);
          pending.push(n);
        }
    }
  }
  const heads = db
    .prepare(
      `
    SELECT t.id,t.parent_id,t.type,t.title,
    CASE WHEN t.type='task' THEN t.user_reviewed=0 ELSE 0 END approval_required,
    CASE WHEN t.type='task' THEN coalesce(t.approved_knowledge_revision_id,
      (SELECT json_extract(payload,'$.knowledge_revision_id') FROM ticket_events
        WHERE ticket_id=t.id AND type='ticket.approved' ORDER BY id DESC LIMIT 1)) END approved_revision_id,
    CASE WHEN trim(t.specification)<>'' THEN 'specification' WHEN t.raw_requirement<>'' THEN 'raw_requirement' ELSE 'title' END field,coalesce(nullif(trim(t.specification),''),t.raw_requirement,'') body,
      r.id revision_id,r.revision FROM tickets t JOIN ticket_knowledge_revisions r
      ON r.id=(SELECT id FROM ticket_knowledge_revisions WHERE ticket_id=t.id ORDER BY revision DESC LIMIT 1)
      WHERE t.id IN (SELECT value FROM json_each(?)) ORDER BY t.id`,
    )
    .all(JSON.stringify([...scope])) as Head[];
  if (heads.length !== scope.size) incomplete = true;
  const versions = new Map(heads.map((r) => [r.id, r.revision_id]));
  const links = [...edges.values()].sort((a, b) => a.id - b.id);
  const retired = new Set<number>();
  const conflicts: Edge[] = [];
  const winners = new Map<number, number>();
  const decisions = db.prepare(
    "SELECT winner FROM ticket_conflict_resolutions WHERE link_id=? AND source_head=? AND target_head=?",
  );
  const resolved: number[][] = [];
  function replace(loser: number, winner: number) {
    if (winners.has(loser) && winners.get(loser) !== winner) incomplete = true;
    winners.set(loser, winner);
    retired.add(loser);
  }
  const relation = (edge: Edge) => [edge.source, edge.target].sort((a, b) => a - b).join(",");
  const pairs = new Set(links.filter((e) => e.link_type === "contradicts").map(relation));
  const replacements = new Map<number, number>();
  for (const edge of links) {
    const a = versions.get(edge.a),
      b = versions.get(edge.b);
    if (!a || !b) continue;
    if (edge.link_type === "supersedes") {
      if (edge.a === edge.b) continue;
      if (edge.source === a && edge.target === b) {
        if (replacements.has(b) && replacements.get(b) !== a) incomplete = true;
        replacements.set(b, a);
      }
      if (pairs.has(relation(edge))) continue;
    } else if (!["contradicts", "blocks"].includes(edge.link_type)) continue;
    const winner = Number(decisions.get(edge.id, a, b)?.winner);
    if (winner !== a && winner !== b) conflicts.push(edge);
    else {
      resolved.push([edge.id, winner]);
      if (a !== b) replace(winner === a ? b : a, winner);
    }
  }
  for (const chain of [winners, replacements])
    for (const start of chain.keys()) {
      const seen = new Set<number>();
      let node = start;
      while (chain.has(node)) {
        if (seen.has(node)) {
          incomplete = true;
          break;
        }
        seen.add(node);
        node = chain.get(node)!;
      }
    }
  const workspace = String(db.prepare("SELECT workspace FROM ticket_graph_identity WHERE id=1").get()!.workspace);
  const digest = hashJson({
    id,
    workspace,
    version: 1,
    heads: heads.map((h) => [h.id, h.revision_id]),
    links,
    resolved,
  });
  const issues = constraintIssues(
    heads.filter((h) => !retired.has(h.revision_id) && ["decision", "requirement"].includes(h.type)),
  );
  const retiredTarget = retired.has(versions.get(id)!);
  const state = incomplete
    ? "incomplete"
    : conflicts.some((c) => c.link_type !== "supersedes")
      ? "blocked"
      : retiredTarget || issues.length || conflicts.length
        ? "needs_review"
        : "clear";
  return {
    heads,
    links,
    retired,
    versions,
    conflicts,
    feature_ticket_id: feature ?? null,
    check: {
      state,
      ...(retiredTarget && { retired_revision_id: versions.get(id) }),
      ...(issues.length ? { issues } : {}),
      scope_digest: digest,
      open: conflicts.length,
      conflict_ids: conflicts.slice(0, 5).map((c) => c.id),
    },
  };
}
