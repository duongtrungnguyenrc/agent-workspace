import type { DatabaseSync } from "node:sqlite";
import { readKnowledgeRevisions, readRevisionLinks } from "../../persistence/ticket-knowledge.ts";
import type { TicketForBrief } from "./collectors.ts";

export function collectFeatureKnowledge(db: DatabaseSync, ticket: Pick<TicketForBrief, "id">) {
  const feature = db
    .prepare(
      `
    WITH RECURSIVE ancestors(id, parent_id, type) AS (
      SELECT id, parent_id, type FROM tickets WHERE id = ?
      UNION
      SELECT t.id, t.parent_id, t.type FROM tickets t JOIN ancestors a ON a.parent_id = t.id
    ) SELECT id FROM ancestors WHERE type = 'feature' LIMIT 1
  `,
    )
    .get(ticket.id) as { id: number } | undefined;
  const anchorId = feature?.id ?? ticket.id;
  const ids = (
    db
      .prepare(
        `
    WITH RECURSIVE descendants(id) AS (
      SELECT id FROM tickets WHERE id = ?
      UNION
      SELECT t.id FROM tickets t JOIN descendants d ON t.parent_id = d.id
    ) SELECT id FROM descendants ORDER BY id
  `,
      )
      .all(anchorId) as Array<{ id: number }>
  ).map((row) => row.id);
  const links = [...new Map(ids.flatMap((id) => readRevisionLinks(db, id)).map((link) => [link.id, link])).values()];
  const referencedIds = new Set(links.flatMap((link) => [link.from.ticket_id, link.to.ticket_id]));
  const allIds = [...new Set([...ids, ...referencedIds])];
  const revisions = allIds.flatMap((id) => readKnowledgeRevisions(db, id));
  const cited = new Set(links.flatMap((link) => [link.from.revision_id, link.to.revision_id]));
  const superseded = new Set(
    links.filter((link) => link.link_type === "supersedes" && !link.from.stale).map((link) => link.to.revision_id),
  );
  const contradictions = links.filter(
    (link) =>
      link.link_type === "contradicts" &&
      !superseded.has(link.from.revision_id) &&
      !superseded.has(link.to.revision_id),
  );
  const feedback = ids.flatMap((id) =>
    db
      .prepare(
        `
    SELECT id, ticket_id, type, actor, payload, created_at FROM ticket_events WHERE ticket_id = ?
      AND type IN ('ticket.user_commented', 'ticket.question_answered', 'ticket.plan_changes_requested',
        'ticket.local_review_requested', 'ticket.local_review_changes_requested', 'ticket.local_review_confirmed',
        'ticket.commit_added', 'ticket.approved', 'ticket.verification_recorded')
    ORDER BY id
  `,
      )
      .all(id),
  );
  return {
    feature_ticket_id: feature?.id ?? null,
    ticket_ids: ids,
    revisions: revisions.filter((row) => row.current || cited.has(row.revision_id)),
    links,
    contradictions,
    unresolved_contradiction_count: contradictions.length,
    feedback,
  };
}
