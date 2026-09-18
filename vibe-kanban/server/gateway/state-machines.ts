export const PROXY_RUN_STATES = [
  "queued",
  "routing",
  "connecting",
  "streaming",
  "completed",
  "failed",
  "cancelled",
] as const;

export type ProxyRunState = (typeof PROXY_RUN_STATES)[number];

export const AGENT_SESSION_STATES = [
  "queued",
  "starting",
  "running",
  "waiting_for_input",
  "stopping",
  "completed",
  "failed",
  "cancelled",
  "interrupted",
  "orphaned",
] as const;

export type AgentSessionState = (typeof AGENT_SESSION_STATES)[number];

export const EXECUTION_LEASE_STATES = [
  "pending",
  "leased",
  "running",
  "completed",
  "failed",
  "cancelled",
  "expired",
] as const;

export type ExecutionLeaseState = (typeof EXECUTION_LEASE_STATES)[number];

const proxyTransitions: Record<ProxyRunState, readonly ProxyRunState[]> = {
  queued: ["routing", "cancelled"],
  routing: ["connecting", "failed", "cancelled"],
  connecting: ["streaming", "failed", "cancelled"],
  streaming: ["completed", "failed", "cancelled"],
  completed: [],
  failed: [],
  cancelled: [],
};

const agentTransitions: Record<
  AgentSessionState,
  readonly AgentSessionState[]
> = {
  queued: ["starting", "cancelled"],
  starting: ["running", "failed", "cancelled", "interrupted", "orphaned"],
  running: [
    "waiting_for_input",
    "stopping",
    "completed",
    "failed",
    "interrupted",
    "orphaned",
  ],
  waiting_for_input: [
    "running",
    "stopping",
    "failed",
    "interrupted",
    "orphaned",
  ],
  stopping: ["cancelled", "completed", "failed", "orphaned"],
  completed: [],
  failed: [],
  cancelled: [],
  interrupted: ["starting", "cancelled", "orphaned"],
  orphaned: ["starting", "cancelled"],
};

const leaseTransitions: Record<
  ExecutionLeaseState,
  readonly ExecutionLeaseState[]
> = {
  pending: ["leased", "cancelled"],
  leased: ["running", "expired", "cancelled"],
  running: ["completed", "failed", "cancelled", "expired"],
  completed: [],
  failed: [],
  cancelled: [],
  expired: ["pending", "cancelled"],
};

export function canTransitionProxyRun(from: ProxyRunState, to: ProxyRunState) {
  return proxyTransitions[from].includes(to);
}

export function canTransitionAgentSession(
  from: AgentSessionState,
  to: AgentSessionState,
) {
  return agentTransitions[from].includes(to);
}

export function canTransitionExecutionLease(
  from: ExecutionLeaseState,
  to: ExecutionLeaseState,
) {
  return leaseTransitions[from].includes(to);
}

export function assertTransition<State extends string>(
  machine: string,
  from: State,
  to: State,
  allowed: (from: State, to: State) => boolean,
) {
  if (!allowed(from, to))
    throw new Error(`invalid ${machine} transition: ${from} -> ${to}`);
}

export function isProxyRunTerminal(state: ProxyRunState) {
  return proxyTransitions[state].length === 0;
}

export function isAgentSessionTerminal(state: AgentSessionState) {
  return agentTransitions[state].length === 0;
}
