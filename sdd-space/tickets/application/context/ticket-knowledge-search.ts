import type { DatabaseSync } from "node:sqlite";
import { collectFeatureKnowledge } from "./feature-knowledge.ts";

const STOP_WORDS = new Set([
  "the",
  "and",
  "for",
  "with",
  "from",
  "this",
  "that",
  "into",
  "must",
  "should",
  "when",
  "cua",
  "của",
  "và",
  "cho",
]);
function normalize(input: string) {
  return String(input || "")
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[“”‘’]/gu, '"')
    .trim();
}
function tokens(input: string) {
  return [
    ...new Set(
      normalize(input)
        .split(/[^\p{L}\p{N}]+/u)
        .filter((token) => token.length > 1 && !STOP_WORDS.has(token)),
    ),
  ];
}

export function searchTicketKnowledge(
  db: DatabaseSync,
  ticketId: number,
  query: string,
  options: { limit?: number; max_bytes?: number } = {},
) {
  const needle = normalize(query);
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
      const type = String(snapshot.type || "");
      let score = revision.current ? 4 : 1;
      if (type === "decision") score += 3;
      if (type === "requirement") score += 2;
      if (snapshot.evidence_kind === "verification" || snapshot.evidence_kind === "review") score += 1;
      for (const [field, value] of fields) {
        const lower = value.toLowerCase();
        if (!lower) continue;
        if (needle && lower.includes(needle)) {
          score +=
            field === "title"
              ? 14
              : field === "raw_requirement"
                ? 10
                : field === "specification"
                  ? 9
                  : field === "source_snapshot"
                    ? 6
                    : 4;
          matchedFields.push(field + ":phrase");
        }
        const matched = terms.filter((term) => lower.includes(term));
        if (matched.length) {
          score += matched.length * (field === "title" ? 5 : field === "raw_requirement" ? 3 : 2);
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
  const selectedIds = new Set(selected.map((result) => result.revision_id));
  const expanded = context.links
    .filter((link) => selectedIds.has(link.from.revision_id) || selectedIds.has(link.to.revision_id))
    .flatMap((link) => [link.from.revision_id, link.to.revision_id])
    .filter((id) => !selectedIds.has(id));
  for (const revisionId of expanded.slice(0, Math.max(0, limit - selected.length))) {
    const related = results.find((result) => result.revision_id === revisionId);
    if (related) {
      related.score = Math.max(related.score, 1);
      related.matched_fields.push("linked_branch");
      selected.push(related);
    }
  }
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
    expanded_revision_ids: expanded,
    unresolved_contradictions: context.contradictions.length,
    truncated: bounded.length < results.length,
    used_bytes: used,
    next_call:
      bounded.length < results.length
        ? "ticket_knowledge_search({ ticket_id: " + ticketId + ", query: " + JSON.stringify(query) + " })"
        : null,
  };
}
