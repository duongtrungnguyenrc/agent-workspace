/**
 * The permission a run asks for, expressed without a filesystem path.
 *
 * The local application describes a run's authority with `WorkspacePermission`, whose `root` is an absolute
 * directory. The cloud may not hold that directory, so the same authority travels as a `WorkspaceId` on the command
 * target plus the scope below. Electron re-attaches the root from its own mapping before it launches anything.
 */
export const PERMISSION_MODES = ['read-only', 'workspace-write', 'full-workspace'] as const;
export type PermissionMode = (typeof PERMISSION_MODES)[number];

export const NETWORK_MODES = ['restricted', 'enabled'] as const;
export type NetworkMode = (typeof NETWORK_MODES)[number];

export const APPROVAL_MODES = ['untrusted', 'on-failure', 'on-request', 'never'] as const;
export type ApprovalMode = (typeof APPROVAL_MODES)[number];

export type PermissionScope = {
  mode: PermissionMode;
  network: NetworkMode;
  approval: ApprovalMode;
  /** Whether the run may read cloud-managed provider credentials. Always an explicit decision, never a default. */
  secrets: boolean;
};

export const READ_ONLY_SCOPE: PermissionScope = {
  mode: 'read-only',
  network: 'restricted',
  approval: 'untrusted',
  secrets: false,
};

const MODE_RANK: Record<PermissionMode, number> = {
  'read-only': 0,
  'workspace-write': 1,
  'full-workspace': 2,
};

const NETWORK_RANK: Record<NetworkMode, number> = {
  restricted: 0,
  enabled: 1,
};

/**
 * `true` when `requested` asks for anything `granted` does not already cover. Each axis is compared on its own, so
 * widening the network while narrowing the filesystem still counts as an escalation.
 */
export const isPermissionEscalation = (
  granted: PermissionScope,
  requested: PermissionScope,
): boolean =>
  MODE_RANK[requested.mode] > MODE_RANK[granted.mode] ||
  NETWORK_RANK[requested.network] > NETWORK_RANK[granted.network] ||
  (requested.secrets && !granted.secrets);

/**
 * Whether the device must ask the person sitting in front of it before the run starts, no matter what the cloud
 * plan already approved. A cloud approval authorizes the work; it cannot by itself authorize the machine.
 */
export const requiresLocalConfirmation = (scope: PermissionScope): boolean =>
  scope.mode !== 'read-only' || scope.network === 'enabled' || scope.secrets;

export const describeScope = (scope: PermissionScope): string =>
  [
    scope.mode,
    `network:${scope.network}`,
    `approval:${scope.approval}`,
    scope.secrets ? 'secrets:yes' : 'secrets:no',
  ].join(' ');

export const scopesEqual = (a: PermissionScope, b: PermissionScope): boolean =>
  a.mode === b.mode &&
  a.network === b.network &&
  a.approval === b.approval &&
  a.secrets === b.secrets;
