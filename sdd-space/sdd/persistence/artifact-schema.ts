export const artifactSchema = `
  CREATE TABLE sdd_artifacts (
    project_id TEXT NOT NULL REFERENCES sdd_projects(id),
    artifact_id TEXT NOT NULL,
    hash TEXT NOT NULL,
    size INTEGER NOT NULL CHECK (size >= 0),
    run_id TEXT NOT NULL,
    step INTEGER NOT NULL,
    producer TEXT NOT NULL REFERENCES sdd_local_actors(id),
    document TEXT NOT NULL,
    PRIMARY KEY(project_id, artifact_id),
    FOREIGN KEY(run_id, step) REFERENCES sdd_workflow_steps(run_id, ordinal)
  ) STRICT;
  CREATE TABLE sdd_evidence (
    project_id TEXT NOT NULL,
    evidence_id TEXT NOT NULL,
    artifact_id TEXT NOT NULL,
    producer TEXT NOT NULL REFERENCES sdd_local_actors(id),
    document TEXT NOT NULL,
    PRIMARY KEY(project_id, evidence_id),
    FOREIGN KEY(project_id, artifact_id) REFERENCES sdd_artifacts(project_id, artifact_id)
  ) STRICT;
`;
