import type { DatabaseSync } from "node:sqlite";

const documents = [
  {
    kind: "entity",
    table: "sdd_knowledge_entity_revisions",
    id: "entity_id",
    title: "json_extract(row.document, '$.name')",
    body: "json_extract(row.document, '$.description')",
  },
  {
    kind: "claim",
    table: "sdd_knowledge_assertions",
    id: "assertion_id",
    title: "json_extract(row.document, '$.statement')",
    body: "json_extract(row.document, '$.truthDomain')",
    condition: "AND row.kind = 'claim'",
  },
  {
    kind: "source",
    table: "sdd_source_snapshots",
    id: "source_id",
    title: "json_extract(row.document, '$.locator')",
    body: `concat_ws(' ', json_extract(row.document, '$.origin'),
      json_extract(row.document, '$.provider'), json_extract(row.document, '$.externalKey'),
      json_extract(row.document, '$.title'))`,
  },
  {
    kind: "evidence",
    table: "sdd_knowledge_evidence_refs",
    id: "evidence_id",
    title: "json_extract(row.document, '$.provenance.locator')",
    body: "json_extract(row.document, '$.relation')",
  },
];

export const knowledgeIndexSchema = `
  CREATE VIRTUAL TABLE sdd_knowledge_fts USING fts5(
    project_token, identity_token, document_id, title, body,
    project_id UNINDEXED, kind UNINDEXED, revision UNINDEXED,
    tokenize = 'unicode61 remove_diacritics 2'
  );
  ${documents
    .map(({ kind, table, id, title, body, condition = "" }) => {
      const addLatest = `
      INSERT INTO sdd_knowledge_fts
        (project_token, identity_token, document_id, title, body, project_id, kind, revision)
      SELECT lower(hex(row.project_id)), lower(hex(row.${id})), row.${id}, ${title}, ${body},
        row.project_id, '${kind}', row.revision
      FROM ${table} row
      WHERE row.revision = (
        SELECT max(other.revision) FROM ${table} other
        WHERE other.project_id = row.project_id AND other.${id} = row.${id}
      ) ${condition}`;
      return `
      ${addLatest};
      CREATE TRIGGER sdd_index_${kind}_insert AFTER INSERT ON ${table}
      BEGIN
        DELETE FROM sdd_knowledge_fts
        WHERE sdd_knowledge_fts MATCH (
          'project_token : "' || lower(hex(NEW.project_id))
          || '" AND identity_token : "' || lower(hex(NEW.${id})) || '"'
        )
          AND kind = '${kind}' AND document_id = NEW.${id} AND project_id = NEW.project_id;
        ${addLatest} AND row.project_id = NEW.project_id AND row.${id} = NEW.${id};
      END;`;
    })
    .join("\n")}
`;

/**
 * Idempotent startup upgrade: append imported source_text (capped to 32 KB) into sdd_knowledge_fts
 * for latest source snapshots without altering sdd_schema_migrations history.
 */
export function ensureSourceTextFtsIndex(db: DatabaseSync) {
  const hasFts = Boolean(
    db.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'sdd_knowledge_fts'").get(),
  );
  const hasImports = Boolean(
    db.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'sdd_source_imports'").get(),
  );
  if (!hasFts || !hasImports) return;

  db.exec(`
    CREATE TRIGGER IF NOT EXISTS sdd_index_source_import_insert AFTER INSERT ON sdd_source_imports
    BEGIN
      DELETE FROM sdd_knowledge_fts
      WHERE sdd_knowledge_fts MATCH (
        'project_token : "' || lower(hex(NEW.project_id))
        || '" AND identity_token : "' || lower(hex(NEW.source_id)) || '"'
      )
        AND kind = 'source' AND document_id = NEW.source_id AND project_id = NEW.project_id;
      INSERT INTO sdd_knowledge_fts
        (project_token, identity_token, document_id, title, body, project_id, kind, revision)
      SELECT lower(hex(row.project_id)), lower(hex(row.source_id)), row.source_id,
        json_extract(row.document, '$.locator'),
        concat_ws(' ',
          json_extract(row.document, '$.origin'),
          json_extract(row.document, '$.provider'),
          json_extract(row.document, '$.externalKey'),
          json_extract(row.document, '$.title'),
          substr(coalesce((
            SELECT imp.source_text FROM sdd_source_imports imp
            WHERE imp.project_id = row.project_id AND imp.source_id = row.source_id AND imp.revision = row.revision
            LIMIT 1
          ), ''), 1, 32768)
        ),
        row.project_id, 'source', row.revision
      FROM sdd_source_snapshots row
      WHERE row.project_id = NEW.project_id AND row.source_id = NEW.source_id AND row.revision = (
        SELECT max(other.revision) FROM sdd_source_snapshots other
        WHERE other.project_id = row.project_id AND other.source_id = row.source_id
      );
    END;
  `);

  // One-time backfill for existing source imports not yet reflected in sdd_knowledge_fts body.
  const rows = db
    .prepare(
      `SELECT s.project_id, s.source_id, s.revision, s.document, imp.source_text
       FROM sdd_source_snapshots s
       JOIN sdd_source_imports imp
         ON imp.project_id = s.project_id AND imp.source_id = s.source_id AND imp.revision = s.revision
       WHERE s.revision = (
         SELECT max(other.revision) FROM sdd_source_snapshots other
         WHERE other.project_id = s.project_id AND other.source_id = s.source_id
       )`,
    )
    .all() as Array<{ project_id: string; source_id: string; revision: number; document: string; source_text: string }>;
  for (const row of rows) {
    const projectToken = Buffer.from(row.project_id).toString("hex");
    const identityToken = Buffer.from(row.source_id).toString("hex");
    const existing = db
      .prepare(
        `SELECT body FROM sdd_knowledge_fts
         WHERE sdd_knowledge_fts MATCH ? AND kind = 'source' AND document_id = ? AND project_id = ?`,
      )
      .get(
        `project_token : "${projectToken}" AND identity_token : "${identityToken}"`,
        row.source_id,
        row.project_id,
      ) as { body?: string } | undefined;
    const snippet = String(row.source_text || "").slice(0, 32_768);
    if (!snippet) continue;
    if (existing?.body && existing.body.includes(snippet.slice(0, Math.min(48, snippet.length)))) continue;
    let doc: { origin?: string; provider?: string; externalKey?: string; title?: string; locator?: string } = {};
    try {
      doc = JSON.parse(row.document);
    } catch {
      continue;
    }
    const body = [doc.origin, doc.provider, doc.externalKey, doc.title, snippet].filter(Boolean).join(" ");
    db.prepare(
      `DELETE FROM sdd_knowledge_fts
       WHERE sdd_knowledge_fts MATCH ? AND kind = 'source' AND document_id = ? AND project_id = ?`,
    ).run(`project_token : "${projectToken}" AND identity_token : "${identityToken}"`, row.source_id, row.project_id);
    db.prepare(
      `INSERT INTO sdd_knowledge_fts
         (project_token, identity_token, document_id, title, body, project_id, kind, revision)
       VALUES (?, ?, ?, ?, ?, ?, 'source', ?)`,
    ).run(projectToken, identityToken, row.source_id, doc.locator || row.source_id, body, row.project_id, row.revision);
  }
}
