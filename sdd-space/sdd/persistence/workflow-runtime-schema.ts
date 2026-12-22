export const workflowRuntimeSchema = `
  CREATE TABLE sdd_workflow_runs (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL REFERENCES sdd_projects(id),
    actor_id TEXT NOT NULL REFERENCES sdd_local_actors(id),
    request_id TEXT NOT NULL,
    request_hash TEXT NOT NULL,
    config_revision INTEGER NOT NULL,
    config_hash TEXT NOT NULL,
    policy_ref TEXT NOT NULL,
    workflow_ref TEXT NOT NULL,
    work_item_ref TEXT NOT NULL,
    state TEXT NOT NULL CHECK (state IN ('queued', 'running', 'waiting_human', 'held', 'succeeded', 'failed', 'cancelled')),
    current_step INTEGER NOT NULL,
    version INTEGER NOT NULL,
    flags TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    UNIQUE (project_id, actor_id, request_id),
    FOREIGN KEY (project_id, config_revision, config_hash)
      REFERENCES sdd_config_revisions(project_id, revision, content_hash)
  ) STRICT;
  CREATE INDEX sdd_workflow_project_state ON sdd_workflow_runs(project_id, state);

  CREATE TABLE sdd_workflow_steps (
    run_id TEXT NOT NULL REFERENCES sdd_workflow_runs(id),
    ordinal INTEGER NOT NULL,
    step_id TEXT NOT NULL,
    state TEXT NOT NULL CHECK (state IN ('queued', 'running', 'waiting_human', 'held', 'succeeded', 'failed', 'cancelled')),
    attempt INTEGER NOT NULL DEFAULT 0,
    available_at TEXT NOT NULL,
    lease_id TEXT UNIQUE,
    lease_actor TEXT REFERENCES sdd_local_actors(id),
    lease_credential TEXT REFERENCES sdd_machine_credentials(id),
    lease_until TEXT,
    outputs TEXT,
    PRIMARY KEY (run_id, ordinal)
  ) STRICT;

  CREATE TABLE sdd_workflow_events (
    sequence INTEGER PRIMARY KEY,
    run_id TEXT NOT NULL REFERENCES sdd_workflow_runs(id),
    ordinal INTEGER NOT NULL,
    version INTEGER NOT NULL,
    type TEXT NOT NULL,
    actor_id TEXT REFERENCES sdd_local_actors(id),
    payload TEXT NOT NULL,
    occurred_at TEXT NOT NULL,
    UNIQUE (run_id, version),
    FOREIGN KEY (run_id, ordinal) REFERENCES sdd_workflow_steps(run_id, ordinal)
  ) STRICT;

  CREATE TABLE sdd_workflow_commands (
    run_id TEXT NOT NULL REFERENCES sdd_workflow_runs(id),
    actor_id TEXT NOT NULL REFERENCES sdd_local_actors(id),
    request_id TEXT NOT NULL,
    request_hash TEXT NOT NULL,
    response TEXT NOT NULL,
    PRIMARY KEY (run_id, actor_id, request_id)
  ) STRICT;
`;

export const workflowReadinessSchema = `
  CREATE TABLE sdd_workflow_context_sessions (
    id TEXT PRIMARY KEY,
    run_id TEXT NOT NULL,
    ordinal INTEGER NOT NULL,
    bundle TEXT NOT NULL,
    started_at TEXT NOT NULL,
    UNIQUE (run_id, ordinal),
    FOREIGN KEY (run_id, ordinal) REFERENCES sdd_workflow_steps(run_id, ordinal)
  ) STRICT;

  CREATE TABLE sdd_workflow_effect_approvals (
    run_id TEXT NOT NULL,
    ordinal INTEGER NOT NULL,
    session_id TEXT NOT NULL REFERENCES sdd_workflow_context_sessions(id),
    executable_id TEXT NOT NULL REFERENCES sdd_executable_tickets(id),
    executable_ref TEXT NOT NULL,
    PRIMARY KEY (run_id, ordinal),
    FOREIGN KEY (run_id, ordinal) REFERENCES sdd_workflow_steps(run_id, ordinal)
  ) STRICT;

`;

export const contextReplaySchema = `
  CREATE TABLE sdd_context_replay_graphs (
    project_id TEXT NOT NULL REFERENCES sdd_projects(id),
    content_hash TEXT NOT NULL,
    document TEXT NOT NULL,
    PRIMARY KEY (project_id, content_hash)
  ) STRICT;
`;
