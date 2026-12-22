import type { DatabaseSync } from "node:sqlite";

export const TICKET_KNOWLEDGE_LINK_TYPES = ["work_item", "constrained_by", "implements", "relates_to"] as const;
export const TICKET_KNOWLEDGE_LINK_STATUSES = ["explicit", "candidate"] as const;

export type TicketKnowledgeLinkType = (typeof TICKET_KNOWLEDGE_LINK_TYPES)[number];
export type TicketKnowledgeLinkStatus = (typeof TICKET_KNOWLEDGE_LINK_STATUSES)[number];

export interface TicketKnowledgeLink {
  id: number;
  ticket_id: number;
  project_id: string;
  entity_id: string;
  entity_kind: string;
  link_type: TicketKnowledgeLinkType;
  link_status: TicketKnowledgeLinkStatus;
  actor: string;
  created_at: string;
}

const VALID_LINK_TYPES = new Set<string>(TICKET_KNOWLEDGE_LINK_TYPES);
const VALID_LINK_STATUSES = new Set<string>(TICKET_KNOWLEDGE_LINK_STATUSES);

function tableExists(db: DatabaseSync, name: string): boolean {
  return Boolean(db.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = ?").get(name));
}

export function listTicketKnowledgeLinks(db: DatabaseSync, ticketId: number): TicketKnowledgeLink[] {
  if (!tableExists(db, "ticket_knowledge_links")) return [];
  return db
    .prepare(
      `SELECT id, ticket_id, project_id, entity_id, entity_kind, link_type, link_status, actor, created_at
       FROM ticket_knowledge_links
       WHERE ticket_id = ?
       ORDER BY link_status DESC, id ASC`,
    )
    .all(ticketId) as unknown as TicketKnowledgeLink[];
}

export function listExplicitLinksForTickets(db: DatabaseSync, ticketIds: number[]): TicketKnowledgeLink[] {
  if (!ticketIds.length || !tableExists(db, "ticket_knowledge_links")) return [];
  const placeholders = ticketIds.map(() => "?").join(", ");
  return db
    .prepare(
      `SELECT id, ticket_id, project_id, entity_id, entity_kind, link_type, link_status, actor, created_at
       FROM ticket_knowledge_links
       WHERE ticket_id IN (${placeholders}) AND link_status = 'explicit'
       ORDER BY id ASC`,
    )
    .all(...ticketIds) as unknown as TicketKnowledgeLink[];
}

export function linkTicketKnowledge(
  db: DatabaseSync,
  input: {
    ticketId: number;
    projectId: string;
    entityId: string;
    linkType?: string;
    linkStatus?: string;
    actor?: string;
    createdAt?: string;
  },
): TicketKnowledgeLink {
  const linkType = input.linkType || "relates_to";
  const linkStatus = input.linkStatus || "explicit";
  if (!VALID_LINK_TYPES.has(linkType)) {
    throw new Error(
      `invalid knowledge link type: ${linkType}. Expected one of: ${TICKET_KNOWLEDGE_LINK_TYPES.join(", ")}`,
    );
  }
  if (!VALID_LINK_STATUSES.has(linkStatus)) {
    throw new Error(
      `invalid knowledge link status: ${linkStatus}. Expected one of: ${TICKET_KNOWLEDGE_LINK_STATUSES.join(", ")}`,
    );
  }
  const ticket = db.prepare("SELECT id FROM tickets WHERE id = ?").get(input.ticketId);
  if (!ticket) throw new Error(`ticket not found: ${input.ticketId}`);

  let entityKind = "";
  if (tableExists(db, "sdd_knowledge_entities")) {
    const entity = db
      .prepare("SELECT kind FROM sdd_knowledge_entities WHERE project_id = ? AND entity_id = ?")
      .get(input.projectId, input.entityId) as { kind: string } | undefined;
    if (!entity) {
      throw new Error(`knowledge entity not found in project ${input.projectId}: ${input.entityId}`);
    }
    entityKind = entity.kind;
  }

  const createdAt = input.createdAt || new Date().toISOString();
  const actor = input.actor || "agent";
  db.prepare(
    `INSERT INTO ticket_knowledge_links
       (ticket_id, project_id, entity_id, entity_kind, link_type, link_status, actor, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(ticket_id, project_id, entity_id, link_type)
     DO UPDATE SET link_status = excluded.link_status, entity_kind = excluded.entity_kind, actor = excluded.actor`,
  ).run(input.ticketId, input.projectId, input.entityId, entityKind, linkType, linkStatus, actor, createdAt);

  return db
    .prepare(
      `SELECT id, ticket_id, project_id, entity_id, entity_kind, link_type, link_status, actor, created_at
       FROM ticket_knowledge_links
       WHERE ticket_id = ? AND project_id = ? AND entity_id = ? AND link_type = ?`,
    )
    .get(input.ticketId, input.projectId, input.entityId, linkType) as unknown as TicketKnowledgeLink;
}

export function unlinkTicketKnowledge(
  db: DatabaseSync,
  input: { ticketId: number; projectId: string; entityId: string; linkType?: string },
): { removed: number } {
  if (!tableExists(db, "ticket_knowledge_links")) return { removed: 0 };
  const result = input.linkType
    ? db
        .prepare(
          "DELETE FROM ticket_knowledge_links WHERE ticket_id = ? AND project_id = ? AND entity_id = ? AND link_type = ?",
        )
        .run(input.ticketId, input.projectId, input.entityId, input.linkType)
    : db
        .prepare("DELETE FROM ticket_knowledge_links WHERE ticket_id = ? AND project_id = ? AND entity_id = ?")
        .run(input.ticketId, input.projectId, input.entityId);
  return { removed: Number(result.changes || 0) };
}

export function deleteTicketKnowledgeLinks(db: DatabaseSync, ticketId: number) {
  if (!tableExists(db, "ticket_knowledge_links")) return;
  db.prepare("DELETE FROM ticket_knowledge_links WHERE ticket_id = ?").run(ticketId);
}

export function findVerifiedSourceMatches(
  db: DatabaseSync,
  ticket: { source_type?: string | null; source_id?: string | null; source_url?: string | null },
): Array<{ project_id: string; entity_id: string; entity_kind: string; match_reason: string }> {
  if (
    !tableExists(db, "sdd_source_snapshots") ||
    !tableExists(db, "sdd_knowledge_entity_revisions") ||
    (!ticket.source_url && !(ticket.source_type && ticket.source_id))
  ) {
    return [];
  }
  const snapshots = db
    .prepare(
      `SELECT project_id, source_id, revision, content_hash, document
       FROM sdd_source_snapshots s
       WHERE s.revision = (
         SELECT MAX(n.revision) FROM sdd_source_snapshots n
         WHERE n.project_id = s.project_id AND n.source_id = s.source_id
       )
       AND (
         (? IS NOT NULL AND ? IS NOT NULL
           AND json_extract(s.document, '$.provider') = ?
           AND json_extract(s.document, '$.externalKey') = ?)
         OR (? IS NOT NULL AND json_extract(s.document, '$.locator') = ?)
       )`,
    )
    .all(
      ticket.source_type ?? null,
      ticket.source_id ?? null,
      ticket.source_type ?? null,
      ticket.source_id ?? null,
      ticket.source_url ?? null,
      ticket.source_url ?? null,
    ) as Array<{ project_id: string; source_id: string; revision: number; content_hash: string }>;

  if (!snapshots.length) return [];
  const snapshotSet = new Set(snapshots.map((s) => `${s.project_id}:${s.source_id}`));
  const matches: Array<{ project_id: string; entity_id: string; entity_kind: string; match_reason: string }> = [];
  const seen = new Set<string>();
  const entities = db
    .prepare(
      `SELECT e.project_id, e.entity_id, e.document
       FROM sdd_knowledge_entity_revisions e
       WHERE e.revision = (
         SELECT MAX(n.revision) FROM sdd_knowledge_entity_revisions n
         WHERE n.project_id = e.project_id AND n.entity_id = e.entity_id
       )`,
    )
    .all() as Array<{ project_id: string; entity_id: string; document: string }>;
  for (const row of entities) {
    try {
      const doc = JSON.parse(row.document) as {
        kind?: string;
        sources?: Array<{ id: string }>;
      };
      if (doc.sources?.some((ref) => snapshotSet.has(`${row.project_id}:${ref.id}`))) {
        const key = `${row.project_id}:${row.entity_id}`;
        if (!seen.has(key)) {
          seen.add(key);
          matches.push({
            project_id: row.project_id,
            entity_id: row.entity_id,
            entity_kind: doc.kind || "",
            match_reason: "source_snapshot_match",
          });
        }
      }
    } catch {
      /* Skip unreadable entity revision. */
    }
  }
  return matches;
}

export function findCandidateKnowledgeEntities(
  db: DatabaseSync,
  ticket: { title: string; specification?: string; raw_requirement?: string },
  excludeKeys: ReadonlySet<string>,
  limit = 5,
): Array<{
  project_id: string;
  entity_id: string;
  kind: string;
  name: string;
  match_reason: string;
  link_status: "candidate";
}> {
  if (!tableExists(db, "sdd_knowledge_entity_revisions")) return [];
  const tokens = [
    ...new Set(
      String(ticket.title || "")
        .toLowerCase()
        .split(/[^a-z0-9]+/u)
        .filter((token) => token.length >= 4),
    ),
  ].slice(0, 8);
  if (!tokens.length) return [];

  const rows = db
    .prepare(
      `SELECT e.project_id, e.entity_id, e.document
       FROM sdd_knowledge_entity_revisions e
       WHERE e.revision = (
         SELECT MAX(n.revision) FROM sdd_knowledge_entity_revisions n
         WHERE n.project_id = e.project_id AND n.entity_id = e.entity_id
       )`,
    )
    .all() as Array<{ project_id: string; entity_id: string; document: string }>;

  const scored: Array<{
    score: number;
    project_id: string;
    entity_id: string;
    kind: string;
    name: string;
    match_reason: string;
    link_status: "candidate";
  }> = [];

  for (const row of rows) {
    const key = `${row.project_id}:${row.entity_id}`;
    if (excludeKeys.has(key)) continue;
    try {
      const doc = JSON.parse(row.document) as { kind?: string; name?: string; description?: string };
      const haystack = `${doc.name || ""} ${doc.description || ""}`.toLowerCase();
      const matched = tokens.filter((token) => haystack.includes(token));
      if (!matched.length) continue;
      scored.push({
        score: matched.length,
        project_id: row.project_id,
        entity_id: row.entity_id,
        kind: doc.kind || "entity",
        name: doc.name || row.entity_id,
        match_reason: `title_keyword_match:${matched.slice(0, 3).join(",")}`,
        link_status: "candidate",
      });
    } catch {
      /* Skip unreadable entity revision. */
    }
  }
  return scored
    .sort((a, b) => b.score - a.score || a.name.localeCompare(b.name))
    .slice(0, limit)
    .map(({ score: _score, ...rest }) => rest);
}
