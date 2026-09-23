-- Devices and workspaces.
--
-- The trust boundary is visible in what these tables do not have. A device row holds a public key and never a
-- private one. A workspace row holds a display name, a remote fingerprint, and a branch, and never an absolute
-- path: the mapping from workspace_id to a directory exists only inside the Electron connector's own storage.

CREATE TABLE IF NOT EXISTS devices (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations (id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  name text NOT NULL,
  platform text NOT NULL,
  app_version text NOT NULL,
  -- PEM ed25519 public half of the keypair generated on the device at enrollment.
  public_key text NOT NULL,
  capabilities jsonb NOT NULL DEFAULT '[]'::jsonb,
  state text NOT NULL DEFAULT 'enrolled',
  last_seen_at timestamptz,
  revoked_at timestamptz,
  revoked_reason text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT devices_platform_check CHECK (platform IN ('darwin', 'win32', 'linux')),
  CONSTRAINT devices_state_check CHECK (state IN ('enrolled', 'online', 'offline', 'revoked'))
);

-- One row per device credential. Rotation inserts a new row and revokes the old one, so a stolen token can be
-- cut off without re-enrolling the machine.
CREATE TABLE IF NOT EXISTS device_credentials (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  device_id uuid NOT NULL REFERENCES devices (id) ON DELETE CASCADE,
  token_hash text NOT NULL UNIQUE,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz,
  revoked_at timestamptz
);

CREATE TABLE IF NOT EXISTS device_sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  device_id uuid NOT NULL REFERENCES devices (id) ON DELETE CASCADE,
  organization_id uuid NOT NULL REFERENCES organizations (id) ON DELETE CASCADE,
  protocol_version integer NOT NULL,
  app_version text NOT NULL,
  negotiated_capabilities jsonb NOT NULL DEFAULT '[]'::jsonb,
  connected_at timestamptz NOT NULL DEFAULT now(),
  last_heartbeat_at timestamptz NOT NULL DEFAULT now(),
  disconnected_at timestamptz,
  disconnect_reason text
);

CREATE TABLE IF NOT EXISTS workspaces (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations (id) ON DELETE CASCADE,
  project_id uuid NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
  display_name text NOT NULL,
  -- A salted digest of the Git remote URL. Enough to recognize the repository, not enough to reconstruct it.
  remote_fingerprint text,
  default_branch text,
  created_by uuid REFERENCES users (id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- Which devices can serve which workspace, and what each reported the last time it connected. A workspace with
-- no available binding is an unschedulable target, which the orchestrator reports as such rather than as failure.
CREATE TABLE IF NOT EXISTS device_workspaces (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  device_id uuid NOT NULL REFERENCES devices (id) ON DELETE CASCADE,
  workspace_id uuid NOT NULL REFERENCES workspaces (id) ON DELETE CASCADE,
  organization_id uuid NOT NULL REFERENCES organizations (id) ON DELETE CASCADE,
  available boolean NOT NULL DEFAULT false,
  branch text,
  remote_fingerprint text,
  capabilities jsonb NOT NULL DEFAULT '[]'::jsonb,
  last_reported_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT device_workspaces_unique UNIQUE (device_id, workspace_id)
);

CREATE INDEX IF NOT EXISTS devices_org_idx ON devices (organization_id) WHERE revoked_at IS NULL;
CREATE INDEX IF NOT EXISTS devices_user_idx ON devices (user_id);
CREATE INDEX IF NOT EXISTS device_credentials_device_idx
  ON device_credentials (device_id) WHERE revoked_at IS NULL;
CREATE INDEX IF NOT EXISTS device_sessions_device_idx
  ON device_sessions (device_id) WHERE disconnected_at IS NULL;
CREATE INDEX IF NOT EXISTS workspaces_project_idx ON workspaces (project_id);
CREATE INDEX IF NOT EXISTS device_workspaces_workspace_idx
  ON device_workspaces (workspace_id) WHERE available = true;
