-- Runs, approvals, commands, events, leases, and the outbox.
--
-- Three ideas shape this schema. Commands are idempotent, so redelivery is free. Events are append-only and
-- ordered by a sequence the database hands out under a row lock, so two writers can never mint the same number.
-- And nothing reaches a socket until the transaction that produced it commits, because delivery goes through an
-- outbox rather than straight from a service method.

CREATE TABLE IF NOT EXISTS approvals (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations (id) ON DELETE CASCADE,
  project_id uuid NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
  -- The digest of the approved plan text. Execution is bound to this exact value; editing the plan produces a
  -- new revision, which no existing approval covers.
  plan_revision text NOT NULL,
  plan_text text NOT NULL,
  requested_permission jsonb NOT NULL,
  state text NOT NULL DEFAULT 'pending',
  requested_by uuid NOT NULL REFERENCES users (id) ON DELETE RESTRICT,
  decided_by uuid REFERENCES users (id) ON DELETE SET NULL,
  decided_at timestamptz,
  decision_note text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT approvals_state_check
    CHECK (state IN ('pending', 'approved', 'rejected', 'invalidated'))
);

CREATE TABLE IF NOT EXISTS runs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations (id) ON DELETE CASCADE,
  project_id uuid NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
  workspace_id uuid NOT NULL REFERENCES workspaces (id) ON DELETE RESTRICT,
  device_id uuid REFERENCES devices (id) ON DELETE SET NULL,
  approval_id uuid REFERENCES approvals (id) ON DELETE RESTRICT,
  requested_by uuid NOT NULL REFERENCES users (id) ON DELETE RESTRICT,
  runtime text NOT NULL,
  prompt text NOT NULL,
  permission jsonb NOT NULL,
  state text NOT NULL DEFAULT 'queued',
  -- Stable across retries of the same intent, so a double-clicked button produces one run.
  idempotency_key text NOT NULL,
  resume_id text,
  last_error jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  completed_at timestamptz,
  CONSTRAINT runs_runtime_check CHECK (runtime IN ('codex', 'claude-code', 'echo')),
  CONSTRAINT runs_state_check CHECK (
    state IN (
      'queued', 'scheduling', 'dispatched', 'running', 'waiting_for_input',
      'waiting_for_approval', 'stopping', 'completed', 'failed', 'cancelled',
      'interrupted', 'orphaned'
    )
  ),
  CONSTRAINT runs_idempotency_unique UNIQUE (project_id, idempotency_key)
);

CREATE TABLE IF NOT EXISTS run_commands (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  run_id uuid NOT NULL REFERENCES runs (id) ON DELETE CASCADE,
  organization_id uuid NOT NULL REFERENCES organizations (id) ON DELETE CASCADE,
  device_id uuid NOT NULL REFERENCES devices (id) ON DELETE CASCADE,
  workspace_id uuid NOT NULL REFERENCES workspaces (id) ON DELETE RESTRICT,
  kind text NOT NULL,
  idempotency_key text NOT NULL,
  state text NOT NULL DEFAULT 'pending',
  permission jsonb NOT NULL,
  approval_id uuid REFERENCES approvals (id) ON DELETE RESTRICT,
  -- The signed envelope exactly as the device will receive it. Stored so a redelivery is byte-identical to the
  -- first attempt, which is what lets the device recognise it as the same command rather than a new one.
  envelope jsonb NOT NULL,
  issued_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  dispatched_at timestamptz,
  received_at timestamptz,
  accepted_at timestamptz,
  settled_at timestamptz,
  attempts integer NOT NULL DEFAULT 0,
  rejection_reason text,
  CONSTRAINT run_commands_kind_check
    CHECK (kind IN ('agent.start', 'agent.input', 'agent.cancel', 'agent.resume', 'workspace.inspect')),
  CONSTRAINT run_commands_state_check CHECK (
    state IN ('pending', 'dispatched', 'received', 'accepted', 'rejected', 'completed', 'failed', 'cancelled', 'expired')
  ),
  CONSTRAINT run_commands_idempotency_unique UNIQUE (run_id, idempotency_key)
);

-- The sequence allocator. One row per run, updated under a row lock, which is what replaces MAX(sequence) + 1
-- and makes concurrent appends safe without serializing the whole events table.
CREATE TABLE IF NOT EXISTS run_event_streams (
  run_id uuid PRIMARY KEY REFERENCES runs (id) ON DELETE CASCADE,
  next_sequence bigint NOT NULL DEFAULT 1,
  acknowledged_sequence bigint NOT NULL DEFAULT 0,
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- Append-only. The unique constraint on (run_id, event_id) is what makes a reconnecting device's replay a no-op.
CREATE TABLE IF NOT EXISTS run_events (
  run_id uuid NOT NULL REFERENCES runs (id) ON DELETE CASCADE,
  sequence bigint NOT NULL,
  event_id uuid NOT NULL,
  command_id uuid REFERENCES run_commands (id) ON DELETE SET NULL,
  organization_id uuid NOT NULL REFERENCES organizations (id) ON DELETE CASCADE,
  kind text NOT NULL,
  payload jsonb NOT NULL,
  local_sequence bigint NOT NULL,
  emitted_at timestamptz NOT NULL,
  received_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (run_id, sequence),
  CONSTRAINT run_events_event_unique UNIQUE (run_id, event_id)
);

-- A mutable projection over the append-only stream: what the console needs to render "this run is waiting on
-- you" without replaying every event.
CREATE TABLE IF NOT EXISTS run_questions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  run_id uuid NOT NULL REFERENCES runs (id) ON DELETE CASCADE,
  organization_id uuid NOT NULL REFERENCES organizations (id) ON DELETE CASCADE,
  request_id text NOT NULL,
  prompt text NOT NULL,
  sensitive boolean NOT NULL DEFAULT false,
  asked_at timestamptz NOT NULL DEFAULT now(),
  answered_at timestamptz,
  answered_by uuid REFERENCES users (id) ON DELETE SET NULL,
  answer_command_id uuid REFERENCES run_commands (id) ON DELETE SET NULL,
  CONSTRAINT run_questions_unique UNIQUE (run_id, request_id)
);

CREATE TABLE IF NOT EXISTS execution_leases (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  run_id uuid NOT NULL REFERENCES runs (id) ON DELETE CASCADE,
  organization_id uuid NOT NULL REFERENCES organizations (id) ON DELETE CASCADE,
  device_id uuid REFERENCES devices (id) ON DELETE SET NULL,
  state text NOT NULL DEFAULT 'pending',
  -- Which worker replica holds it. A lease whose holder died is reclaimed on expiry, not on shutdown.
  worker_id text,
  claimed_at timestamptz,
  heartbeat_at timestamptz,
  expires_at timestamptz,
  released_at timestamptz,
  attempts integer NOT NULL DEFAULT 0,
  CONSTRAINT execution_leases_state_check
    CHECK (state IN ('pending', 'leased', 'running', 'completed', 'failed', 'cancelled', 'expired'))
);

-- One live lease per run. Two workers cannot hold the same run at once, enforced by the database rather than by
-- everyone remembering to check.
CREATE UNIQUE INDEX IF NOT EXISTS execution_leases_active_unique
  ON execution_leases (run_id)
  WHERE state IN ('pending', 'leased', 'running');

-- The transactional outbox. A service writes here inside the same transaction as the state change it announces,
-- so a committed change is always eventually delivered and an aborted one is never delivered at all.
CREATE TABLE IF NOT EXISTS outbox_messages (
  id bigserial PRIMARY KEY,
  organization_id uuid REFERENCES organizations (id) ON DELETE CASCADE,
  target_kind text NOT NULL,
  target_device_id uuid REFERENCES devices (id) ON DELETE CASCADE,
  room text,
  channel text NOT NULL,
  payload jsonb NOT NULL,
  available_at timestamptz NOT NULL DEFAULT now(),
  claimed_by text,
  claimed_at timestamptz,
  dispatched_at timestamptz,
  attempts integer NOT NULL DEFAULT 0,
  last_error text,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT outbox_messages_target_check CHECK (target_kind IN ('device', 'room')),
  CONSTRAINT outbox_messages_target_present CHECK (
    (target_kind = 'device' AND target_device_id IS NOT NULL) OR
    (target_kind = 'room' AND room IS NOT NULL)
  )
);

CREATE INDEX IF NOT EXISTS runs_project_state_idx ON runs (project_id, state, created_at DESC);
CREATE INDEX IF NOT EXISTS runs_device_active_idx
  ON runs (device_id)
  WHERE state NOT IN ('completed', 'failed', 'cancelled');
CREATE INDEX IF NOT EXISTS run_commands_device_pending_idx
  ON run_commands (device_id, state)
  WHERE state IN ('pending', 'dispatched');
CREATE INDEX IF NOT EXISTS run_commands_run_idx ON run_commands (run_id, issued_at);
CREATE INDEX IF NOT EXISTS run_events_org_time_idx ON run_events (organization_id, received_at DESC);
CREATE INDEX IF NOT EXISTS run_questions_open_idx ON run_questions (run_id) WHERE answered_at IS NULL;
CREATE INDEX IF NOT EXISTS execution_leases_expiry_idx
  ON execution_leases (expires_at)
  WHERE state IN ('leased', 'running');
CREATE INDEX IF NOT EXISTS outbox_messages_undispatched_idx
  ON outbox_messages (available_at)
  WHERE dispatched_at IS NULL;
