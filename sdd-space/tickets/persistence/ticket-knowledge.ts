import type { DatabaseSync, SQLOutputValue } from "node:sqlite";

export const REVISION_LINK_TYPES = [
  "contains",
  "implements",
  "supported_by",
  "supersedes",
  "contradicts",
  "responds_to",
  "refines",
  "derived_from",
  "verified_by",
  "reviewed_by",
  "changes",
  "blocks",
  "relates_to",
] as const;

export const TICKET_KNOWLEDGE_FIELDS = [
  "parent_id",
  "type",
  "title",
  "kind",
  "evidence_kind",
  "raw_requirement",
  "specification",
  "execution_plan",
  "source_type",
  "source_id",
  "source_url",
  "source_snapshot",
  "source_evidence",
] as const;

type RevisionRow = {
  id: number;
  ticket_id: number;
  revision: number;
  actor: string;
  created_at: string;
  document: string;
};
type LinkRow = {
  id: number;
  from_revision_id: number;
  to_revision_id: number;
  link_type: (typeof REVISION_LINK_TYPES)[number];
  actor: string;
  created_at: string;
};

export function initializeTicketKnowledge(db: DatabaseSync) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS ticket_knowledge_revisions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      ticket_id INTEGER NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
      revision INTEGER NOT NULL,
      actor TEXT NOT NULL,
      document TEXT NOT NULL,
      created_at TEXT NOT NULL,
      UNIQUE(ticket_id, revision)
    );
    CREATE TABLE IF NOT EXISTS ticket_revision_links (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      from_revision_id INTEGER NOT NULL REFERENCES ticket_knowledge_revisions(id) ON DELETE CASCADE,
      to_revision_id INTEGER NOT NULL REFERENCES ticket_knowledge_revisions(id) ON DELETE CASCADE,
      link_type TEXT NOT NULL CHECK (link_type IN (${REVISION_LINK_TYPES.map((type) => "\x27" + type + "\x27").join(", ")})),
      actor TEXT NOT NULL,
      created_at TEXT NOT NULL,
      CHECK (from_revision_id <> to_revision_id),
      UNIQUE(from_revision_id, to_revision_id, link_type)
    );
    CREATE INDEX IF NOT EXISTS ticket_approval_history ON ticket_events(ticket_id,id) WHERE type='ticket.approved';
    CREATE TABLE IF NOT EXISTS ticket_graph_identity (
      id INTEGER PRIMARY KEY CHECK(id=1), workspace TEXT NOT NULL
    );
    INSERT OR IGNORE INTO ticket_graph_identity(id,workspace) VALUES(1,hex(randomblob(16)));
    CREATE TABLE IF NOT EXISTS ticket_conflict_reads (
      ticket_id INTEGER NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
      link_id INTEGER NOT NULL REFERENCES ticket_revision_links(id) ON DELETE CASCADE,
      digest TEXT NOT NULL, next_offset INTEGER NOT NULL, impact TEXT,
      PRIMARY KEY(ticket_id,link_id,digest)
    );
    CREATE TABLE IF NOT EXISTS ticket_conflict_checks (
      id INTEGER PRIMARY KEY, ticket_id INTEGER NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
      revision_id INTEGER NOT NULL REFERENCES ticket_knowledge_revisions(id) ON DELETE CASCADE,
      action TEXT NOT NULL, scope_digest TEXT NOT NULL, candidate TEXT NOT NULL,
      evidence TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      UNIQUE(ticket_id,revision_id,action,scope_digest,candidate,evidence)
    );
    CREATE TABLE IF NOT EXISTS ticket_conflict_resolutions (
      id INTEGER PRIMARY KEY, link_id INTEGER NOT NULL REFERENCES ticket_revision_links(id) ON DELETE CASCADE,
      source_head INTEGER NOT NULL REFERENCES ticket_knowledge_revisions(id) ON DELETE CASCADE,
      target_head INTEGER NOT NULL REFERENCES ticket_knowledge_revisions(id) ON DELETE CASCADE,
      winner INTEGER NOT NULL REFERENCES ticket_knowledge_revisions(id) ON DELETE CASCADE,
      reason TEXT NOT NULL, scope_digest TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      UNIQUE(link_id, source_head, target_head)
    );
    CREATE INDEX IF NOT EXISTS ticket_revision_links_target ON ticket_revision_links(to_revision_id);
  `);
  const missing = db
    .prepare(
      `
    SELECT id, updated_at FROM tickets WHERE NOT EXISTS (
      SELECT 1 FROM ticket_knowledge_revisions WHERE ticket_id = tickets.id
    )
  `,
    )
    .all() as Array<{ id: number; updated_at: string }>;
  for (const row of missing) appendKnowledgeRevision(db, row.id, "unknown", row.updated_at);
}

export function appendKnowledgeRevision(db: DatabaseSync, ticketId: number, actor: string, stamp: string) {
  const row = db.prepare(`SELECT ${TICKET_KNOWLEDGE_FIELDS.join(", ")} FROM tickets WHERE id = ?`).get(ticketId);
  if (!row) throw new Error(`ticket not found: ${ticketId}`);
  let evidence: unknown = null;
  try {
    evidence = JSON.parse(String(row.source_evidence || "[]"));
  } catch {
    evidence = row.source_evidence;
  }
  const document = JSON.stringify({ ...row, source_evidence: evidence });
  db.prepare(
    `
    INSERT INTO ticket_knowledge_revisions(ticket_id, revision, actor, document, created_at)
    SELECT ?, COALESCE(MAX(revision), 0) + 1, ?, ?, ?
    FROM ticket_knowledge_revisions WHERE ticket_id = ?
  `,
  ).run(ticketId, actor, document, stamp, ticketId);
}

function citation(row: Pick<RevisionRow, "id" | "ticket_id" | "revision">) {
  return { revision_id: row.id, ticket_id: row.ticket_id, revision: row.revision };
}

export function readKnowledgeRevisions(db: DatabaseSync, ticketId: number) {
  const rows = db
    .prepare("SELECT * FROM ticket_knowledge_revisions WHERE ticket_id = ? ORDER BY revision DESC")
    .all(ticketId) as RevisionRow[];
  return rows.map((row, index) => ({
    ...citation(row),
    actor: row.actor,
    created_at: row.created_at,
    current: index === 0,
    snapshot: JSON.parse(row.document) as Record<(typeof TICKET_KNOWLEDGE_FIELDS)[number], SQLOutputValue>,
  }));
}

export function readRevisionLinks(db: DatabaseSync, ticketId: number) {
  const rows = db
    .prepare(
      `
    SELECT l.*, a.ticket_id AS from_ticket, a.revision AS from_revision,
      b.ticket_id AS to_ticket, b.revision AS to_revision,
      EXISTS(SELECT 1 FROM ticket_knowledge_revisions WHERE ticket_id = a.ticket_id AND revision > a.revision) AS from_stale,
      EXISTS(SELECT 1 FROM ticket_knowledge_revisions WHERE ticket_id = b.ticket_id AND revision > b.revision) AS to_stale
    FROM ticket_revision_links l
    JOIN ticket_knowledge_revisions a ON a.id = l.from_revision_id
    JOIN ticket_knowledge_revisions b ON b.id = l.to_revision_id
    WHERE a.ticket_id = ? OR b.ticket_id = ?
    ORDER BY l.id
  `,
    )
    .all(ticketId, ticketId) as Array<
    LinkRow & {
      from_ticket: number;
      from_revision: number;
      to_ticket: number;
      to_revision: number;
      from_stale: number;
      to_stale: number;
    }
  >;
  return rows.map((row) => ({
    id: row.id,
    link_type: row.link_type,
    from: {
      revision_id: row.from_revision_id,
      ticket_id: row.from_ticket,
      revision: row.from_revision,
      stale: Boolean(row.from_stale),
    },
    to: {
      revision_id: row.to_revision_id,
      ticket_id: row.to_ticket,
      revision: row.to_revision,
      stale: Boolean(row.to_stale),
    },
    actor: row.actor,
    created_at: row.created_at,
  }));
}

export function addRevisionLink(
  db: DatabaseSync,
  input: {
    ticketId: number;
    fromId: number;
    toId: number;
    type: string;
    actor: string;
    stamp: string;
  },
) {
  const { ticketId, fromId, toId, type, actor, stamp } = input;
  if (!REVISION_LINK_TYPES.some((value) => value === type)) throw new Error(`invalid revision link type: ${type}`);
  const find = db.prepare("SELECT id, ticket_id, revision FROM ticket_knowledge_revisions WHERE id = ?");
  const from = find.get(fromId) as RevisionRow | undefined;
  const to = find.get(toId) as RevisionRow | undefined;
  if (!from || from.ticket_id !== ticketId || !to || fromId === toId) {
    throw new Error("revision link requires two distinct existing revisions and a source revision owned by the ticket");
  }
  if (type === "supersedes" && from.ticket_id === to.ticket_id && from.revision <= to.revision) {
    throw new Error("a superseding revision must be newer than the revision it replaces");
  }
  db.prepare(
    `
    INSERT INTO ticket_revision_links (from_revision_id, to_revision_id, link_type, actor, created_at)
    VALUES (?, ?, ?, ?, ?) ON CONFLICT(from_revision_id, to_revision_id, link_type) DO NOTHING
  `,
  ).run(fromId, toId, type, actor, stamp);
  return readRevisionLinks(db, ticketId).find(
    (link) => link.from.revision_id === fromId && link.to.revision_id === toId && link.link_type === type,
  );
}
