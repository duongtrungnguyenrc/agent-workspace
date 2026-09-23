/**
 * The IPC surface, named once and imported by both sides.
 *
 * This list *is* the allowlist. The preload script exposes exactly these channels and nothing else, so the
 * renderer's reach is bounded by a file both the main process and the renderer compile against — not by what
 * someone remembered to check at runtime.
 */
export const IPC_CHANNELS = {
  getState: 'connector:get-state',
  enroll: 'connector:enroll',
  signOut: 'connector:sign-out',
  chooseWorkspace: 'connector:choose-workspace',
  listWorkspaces: 'connector:list-workspaces',
  removeWorkspace: 'connector:remove-workspace',
  connect: 'connector:connect',
  disconnect: 'connector:disconnect',
  resolveConfirmation: 'connector:resolve-confirmation',
  stateChanged: 'connector:state-changed',
  confirmationRequested: 'connector:confirmation-requested',
  logAppended: 'connector:log-appended',
} as const;

export type IpcChannel = (typeof IPC_CHANNELS)[keyof typeof IPC_CHANNELS];

export type ConnectionStatus = 'signed-out' | 'offline' | 'connecting' | 'online' | 'error';

/** What the renderer is allowed to know. No token, no private key, no absolute path leaves the main process. */
export type ConnectorState = {
  status: ConnectionStatus;
  cloudUrl: string;
  deviceName: string | null;
  deviceId: string | null;
  organizationId: string | null;
  appVersion: string;
  protocolVersion: number;
  lastError: string | null;
  pendingCommands: number;
  unsentEvents: number;
  activeRuns: string[];
  workspaces: WorkspaceSummary[];
};

/**
 * A workspace as the renderer sees it.
 *
 * `displayPath` is a shortened, home-relative rendering for the person at the keyboard. The real absolute path
 * stays in the main process and is never sent to the cloud, because the renderer is the one part of this
 * application that runs untrusted web content.
 */
export type WorkspaceSummary = {
  workspaceId: string;
  displayName: string;
  displayPath: string;
  branch: string | null;
  available: boolean;
  problem: string | null;
};

export type EnrollRequest = {
  cloudUrl: string;
  email: string;
  password: string;
  organizationId: string;
  deviceName: string;
};

export type ChooseWorkspaceRequest = {
  workspaceId: string;
  displayName: string;
};

/** A question the main process must have answered locally before it will run something. */
export type ConfirmationRequest = {
  id: string;
  runId: string;
  workspaceName: string;
  summary: string;
  permission: string;
};

export type ConfirmationResponse = {
  id: string;
  approved: boolean;
};

export type LogEntry = {
  at: string;
  level: 'info' | 'warn' | 'error';
  message: string;
};
