import type { DatabaseSync } from "node:sqlite";
import { collectFeatureKnowledge } from "./feature-knowledge.ts";

function tokens(input: string) {
  return [
    ...new Set(
      input
        .toLowerCase()
        .split(/[^\p{L}\p{N}]+/u)
        .filter((token) => token.length > 1),
    ),
  ];
}

export function searchTicketKnowledge(
  db: DatabaseSync,
  ticketId: number,
  query: string,
  options: { limit?: number; max_bytes?: number } = {},
) {
  const needle = String(query || "")
    .trim()
    .toLowerCase();
  const terms = tokens(needle);
  const context = collectFeatureKnowledge(db, { id: ticketId });
  const linksByRevision = new Map<number, any[]>();
  for (const link of context.links) {
    for (const revision of [link.from.revision_id, link.to.revision_id]) {
      const list = linksByRevision.get(revision) || [];
      list.push(link);
      linksByRevision.set(revision, list);
    }
  }
  const results = context.revisions
    .map((revision) => {
      const snapshot = revision.snapshot as Record<string, unknown>;
      const fields = Object.entries({
        title: snapshot.title,
        raw_requirement: snapshot.raw_requirement,
        specification: snapshot.specification,
        execution_plan: snapshot.execution_plan,
        source_snapshot: snapshot.source_snapshot,
        source_url: snapshot.source_url,
        evidence_kind: snapshot.evidence_kind,
        type: snapshot.type,
      }).map(([field, value]) => [field, String(value || "")] as const);
      const matchedFields: string[] = [];
      let score = revision.current ? 2 : 1;
      for (const [field, value] of fields) {
        const lower = value.toLowerCase();
        if (!lower) continue;
        if (needle && lower.includes(needle)) {
          score += field === "title" ? 12 : field === "specification" ? 8 : 5;
          matchedFields.push(field + ":phrase");
        }
        const matched = terms.filter((term) => lower.includes(term));
        if (matched.length) {
          score += matched.length * (field === "title" ? 4 : 1);
          matchedFields.push(field + ":terms");
        }
      }
      if (needle === "sdd-" + revision.ticket_id || needle === String(revision.ticket_id)) {
        score += 30;
        matchedFields.push("ticket_id:exact");
      }
      const links = linksByRevision.get(revision.revision_id) || [];
      score += Math.min(links.length * 2, 8);
      return {
        revision_id: revision.revision_id,
        ticket_id: revision.ticket_id,
        revision: revision.revision,
        current: revision.current,
        actor: revision.actor,
        created_at: revision.created_at,
        score,
        matched_fields: [...new Set(matchedFields)],
        snapshot,
        links,
        contradiction: context.contradictions.some(
          (link) => link.from.revision_id === revision.revision_id || link.to.revision_id === revision.revision_id,
        ),
      };
    })
    .filter((result) => !needle || result.matched_fields.length);
  results.sort((a, b) => b.score - a.score || Number(b.current) - Number(a.current) || b.revision_id - a.revision_id);
  const limit = Math.max(1, Math.min(100, options.limit || 20));
  const selected = results.slice(0, limit);
  const maxBytes = options.max_bytes || 32 * 1024;
  const bounded: typeof selected = [];
  let used = 0;
  for (const result of selected) {
    const bytes = Buffer.byteLength(JSON.stringify(result), "utf8");
    if (used + bytes > maxBytes && bounded.length) break;
    bounded.push(result);
    used += bytes;
  }
  return {
    query,
    feature_ticket_id: context.feature_ticket_id,
    results: bounded,
    total_matches: results.length,
    truncated: bounded.length < results.length,
    used_bytes: used,
    next_call:
      bounded.length < results.length
        ? "ticket_knowledge_search({ ticket_id: " + ticketId + ", query: " + JSON.stringify(query) + " })"
        : null,
  };
}
