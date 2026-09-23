/**
 * Lifecycle rules for everything the control plane can hand out or lose.
 *
 * `AgentSessionState` and `ExecutionLeaseState` keep the transitions the local application already enforces in
 * `server/gateway/state-machines.ts`, so a migrated run cannot reach a state the local UI has never rendered.
 * `CommandState` and `DeviceState` are new: they describe delivery across a link that can drop mid-command.
 */
export const RUN_STATES = [
  'queued',
  'scheduling',
  'dispatched',
  'running',
  'waiting_for_input',
  'waiting_for_approval',
  'stopping',
  'completed',
  'failed',
  'cancelled',
  'interrupted',
  'orphaned',
] as const;

export type RunState = (typeof RUN_STATES)[number];

export const COMMAND_STATES = [
  'pending',
  'dispatched',
  'received',
  'accepted',
  'rejected',
  'completed',
  'failed',
  'cancelled',
  'expired',
] as const;

export type CommandState = (typeof COMMAND_STATES)[number];

export const EXECUTION_LEASE_STATES = [
  'pending',
  'leased',
  'running',
  'completed',
  'failed',
  'cancelled',
  'expired',
] as const;

export type ExecutionLeaseState = (typeof EXECUTION_LEASE_STATES)[number];

export const DEVICE_STATES = ['enrolled', 'online', 'offline', 'revoked'] as const;

export type DeviceState = (typeof DEVICE_STATES)[number];

const runTransitions: Record<RunState, readonly RunState[]> = {
  queued: ['scheduling', 'cancelled', 'failed'],
  scheduling: ['dispatched', 'queued', 'failed', 'cancelled'],
  dispatched: ['running', 'failed', 'cancelled', 'interrupted', 'orphaned'],
  running: [
    'waiting_for_input',
    'waiting_for_approval',
    'stopping',
    'completed',
    'failed',
    'interrupted',
    'orphaned',
  ],
  waiting_for_input: ['running', 'stopping', 'failed', 'interrupted', 'orphaned'],
  waiting_for_approval: ['running', 'stopping', 'failed', 'cancelled', 'interrupted', 'orphaned'],
  stopping: ['cancelled', 'completed', 'failed', 'orphaned'],
  completed: [],
  failed: [],
  cancelled: [],
  // A dropped connection is recoverable: the device reconnects and resumes, or the operator gives up on it.
  interrupted: ['dispatched', 'running', 'cancelled', 'orphaned'],
  orphaned: ['dispatched', 'cancelled'],
};

const commandTransitions: Record<CommandState, readonly CommandState[]> = {
  pending: ['dispatched', 'cancelled', 'expired'],
  dispatched: ['received', 'pending', 'cancelled', 'expired', 'failed'],
  received: ['accepted', 'rejected', 'cancelled', 'expired'],
  accepted: ['completed', 'failed', 'cancelled'],
  rejected: [],
  completed: [],
  failed: [],
  cancelled: [],
  // An expired command returns to the queue only when the caller reissues it under a fresh expiry.
  expired: [],
};

const leaseTransitions: Record<ExecutionLeaseState, readonly ExecutionLeaseState[]> = {
  pending: ['leased', 'cancelled'],
  leased: ['running', 'expired', 'cancelled'],
  running: ['completed', 'failed', 'cancelled', 'expired'],
  completed: [],
  failed: [],
  cancelled: [],
  expired: ['pending', 'cancelled'],
};

const deviceTransitions: Record<DeviceState, readonly DeviceState[]> = {
  enrolled: ['online', 'offline', 'revoked'],
  online: ['offline', 'revoked'],
  offline: ['online', 'revoked'],
  revoked: [],
};

export const canTransitionRun = (from: RunState, to: RunState): boolean =>
  runTransitions[from].includes(to);

export const canTransitionCommand = (from: CommandState, to: CommandState): boolean =>
  commandTransitions[from].includes(to);

export const canTransitionExecutionLease = (
  from: ExecutionLeaseState,
  to: ExecutionLeaseState,
): boolean => leaseTransitions[from].includes(to);

export const canTransitionDevice = (from: DeviceState, to: DeviceState): boolean =>
  deviceTransitions[from].includes(to);

export const isRunTerminal = (state: RunState): boolean => runTransitions[state].length === 0;

export const isCommandTerminal = (state: CommandState): boolean =>
  commandTransitions[state].length === 0;

export const isLeaseTerminal = (state: ExecutionLeaseState): boolean =>
  leaseTransitions[state].length === 0;

export function assertTransition<State extends string>(
  machine: string,
  from: State,
  to: State,
  allowed: (from: State, to: State) => boolean,
): void {
  if (!allowed(from, to)) {
    throw new Error(`invalid ${machine} transition: ${from} -> ${to}`);
  }
}
