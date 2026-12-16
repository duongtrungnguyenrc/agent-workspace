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
