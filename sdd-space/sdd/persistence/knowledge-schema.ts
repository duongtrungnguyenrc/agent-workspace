export const knowledgeAssertionSchema = `
  CREATE TABLE sdd_source_snapshots (
    project_id TEXT NOT NULL REFERENCES sdd_projects(id),
    source_id TEXT NOT NULL,
    revision INTEGER NOT NULL CHECK (revision > 0),
    content_hash TEXT NOT NULL,
    document TEXT NOT NULL,
    PRIMARY KEY (project_id, source_id, revision),
    UNIQUE (project_id, source_id, revision, content_hash)
  ) STRICT;

  CREATE TABLE sdd_knowledge_assertions (
    project_id TEXT NOT NULL,
    assertion_id TEXT NOT NULL,
    revision INTEGER NOT NULL CHECK (revision > 0),
    content_hash TEXT NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('claim', 'relationship')),
    subject_id TEXT NOT NULL,
    subject_revision INTEGER NOT NULL,
    subject_hash TEXT NOT NULL,
    predicate TEXT,
    object_id TEXT,
    object_revision INTEGER,
    object_hash TEXT,
    lifecycle TEXT NOT NULL,
    actor_id TEXT NOT NULL REFERENCES sdd_local_actors(id),
    created_at TEXT NOT NULL,
    document TEXT NOT NULL,
    PRIMARY KEY (project_id, assertion_id, revision),
    UNIQUE (project_id, assertion_id, revision, content_hash),
    CHECK (
      (kind = 'claim' AND predicate IS NULL AND object_id IS NULL AND object_revision IS NULL AND object_hash IS NULL)
      OR (kind = 'relationship' AND predicate IS NOT NULL AND object_id IS NOT NULL AND object_revision IS NOT NULL AND object_hash IS NOT NULL)
    ),
    FOREIGN KEY (project_id, subject_id, subject_revision, subject_hash)
      REFERENCES sdd_knowledge_entity_revisions(project_id, entity_id, revision, content_hash),
    FOREIGN KEY (project_id, object_id, object_revision, object_hash)
      REFERENCES sdd_knowledge_entity_revisions(project_id, entity_id, revision, content_hash)
  ) STRICT;
  CREATE INDEX sdd_graph_subject ON sdd_knowledge_assertions
    (project_id, subject_id, kind, predicate, lifecycle, assertion_id, revision);

  CREATE TABLE sdd_knowledge_citations (
    project_id TEXT NOT NULL,
    assertion_id TEXT NOT NULL,
    assertion_revision INTEGER NOT NULL,
    ordinal INTEGER NOT NULL,
    source_id TEXT NOT NULL,
    source_revision INTEGER NOT NULL,
    source_hash TEXT NOT NULL,
    locator TEXT NOT NULL,
    PRIMARY KEY (project_id, assertion_id, assertion_revision, ordinal),
    FOREIGN KEY (project_id, assertion_id, assertion_revision)
      REFERENCES sdd_knowledge_assertions(project_id, assertion_id, revision),
    FOREIGN KEY (project_id, source_id, source_revision, source_hash)
      REFERENCES sdd_source_snapshots(project_id, source_id, revision, content_hash)
  ) STRICT;

  CREATE TABLE sdd_knowledge_evidence_refs (
    project_id TEXT NOT NULL,
    evidence_id TEXT NOT NULL,
    revision INTEGER NOT NULL CHECK (revision > 0),
    claim_id TEXT NOT NULL,
    claim_revision INTEGER NOT NULL,
    claim_hash TEXT NOT NULL,
    source_id TEXT NOT NULL,
    source_revision INTEGER NOT NULL,
    source_hash TEXT NOT NULL,
    document TEXT NOT NULL,
    PRIMARY KEY (project_id, evidence_id, revision),
    FOREIGN KEY (project_id, claim_id, claim_revision, claim_hash)
      REFERENCES sdd_knowledge_assertions(project_id, assertion_id, revision, content_hash),
    FOREIGN KEY (project_id, source_id, source_revision, source_hash)
      REFERENCES sdd_source_snapshots(project_id, source_id, revision, content_hash)
  ) STRICT;
  CREATE INDEX sdd_evidence_claim ON sdd_knowledge_evidence_refs
    (project_id, claim_id, claim_revision, claim_hash);
`;
