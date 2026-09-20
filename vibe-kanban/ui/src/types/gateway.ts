export type ProviderProtocol =
  "openai-compatible" | "anthropic-compatible" | "custom";

export interface CredentialReference {
  id: string;
  label: string;
  present: boolean;
  version: number;
  hint: string;
  updatedAt: string;
}

export interface ProviderHealth {
  status: "unknown" | "healthy" | "degraded" | "unavailable";
  /** Who the runtime is signed in as, for a provider that borrows this machine's sign-in. */
  account?: string;
  checkedAt?: string;
  latencyMs?: number;
  error?: string;
}

/** The environment an agent runtime is launched with when it talks to this provider. */
export type ProviderWireApi = "chat" | "responses";
/** Where credentials come from: a key in the vault, or the sign-in the runtime already has on this machine. */
export type ProviderAuthMode = "credential" | "account";

export interface ProviderRuntimeEnv {
  baseUrlVar: string;
  authVar: string;
  /** How Codex should talk to this endpoint, since it selects a provider by configuration rather than by environment. */
  wireApi: ProviderWireApi;
  auth: ProviderAuthMode;
  extra: Record<string, string>;
}

export interface GatewayProvider {
  id: string;
  name: string;
  protocol: ProviderProtocol;
  baseUrl: string;
  credentialRef?: CredentialReference;
  timeoutMs: number;
  runtimeEnv: ProviderRuntimeEnv;
  enabled: boolean;
  health: ProviderHealth;
  createdAt: string;
  updatedAt: string;
}

export interface ModelCapabilities {
  contextWindow: number;
  maxOutputTokens?: number;
  streaming: boolean;
  tools: boolean;
  vision: boolean;
  reasoning: boolean;
}

export interface ModelPricing {
  currency: "USD";
  inputPerMillion: number;
  outputPerMillion: number;
  cachedInputPerMillion?: number;
}

export interface GatewayModel {
  id: string;
  providerId: string;
  upstreamId: string;
  displayName: string;
  capabilities: ModelCapabilities;
  pricing: ModelPricing | null;
  enabled: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface GatewayRouteAlias {
  id: string;
  name: string;
  modelId: string;
  description: string;
  enabled: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface GatewayRegistry {
  providers: GatewayProvider[];
  models: GatewayModel[];
  routes: GatewayRouteAlias[];
}

export type ProviderInput = Omit<
  GatewayProvider,
  "credentialRef" | "health" | "createdAt" | "updatedAt"
> & { credentialId?: string | null };
export type ModelInput = Omit<GatewayModel, "createdAt" | "updatedAt">;
export type RouteAliasInput = Omit<
  GatewayRouteAlias,
  "createdAt" | "updatedAt"
>;

export interface GatewayConversation {
  id: string;
  title: string;
  ticketId: number | null;
  archived: boolean;
  createdAt: string;
  updatedAt: string;
  agentRuns?: number;
}
export interface GatewayMessage {
  id: string;
  conversationId: string;
  runId: string | null;
  sequence: number;
  role: "system" | "user" | "assistant" | "tool";
  content: string;
  metadata: Record<string, unknown>;
  createdAt: string;
}
export interface GatewayRun {
  id: string;
  conversationId: string;
  ticketId: number | null;
  kind: "proxy" | "agent";
  status: string;
  providerId: string | null;
  modelId: string | null;
  routeId: string | null;
  runtimeId: string | null;
  retryOf: string | null;
  createdAt: string;
  updatedAt: string;
  completedAt: string | null;
}
export interface GatewayRunEvent {
  runId: string;
  sequence: number;
  type: string;
  payload: Record<string, unknown>;
  createdAt: string;
}
export interface GatewayAgentSession {
  id: string;
  runId: string;
  runtimeId: string;
  workspaceId: string;
  status: string;
  resumeId: string | null;
  processId: number | null;
  lastSeenAt: string;
}
export interface GatewayInputRequest {
  requestId: string;
  prompt: string;
  kind: "text" | "approval" | "questions";
  metadata: Record<string, unknown>;
  sensitive: number;
  status: string;
}
export interface GatewayWorkspace {
  id: string;
  root: string;
  permissionMode: "read-only" | "workspace-write" | "full-workspace";
  networkMode: "restricted" | "enabled";
  approvalMode: "untrusted" | "on-failure" | "on-request" | "never";
  reasoningEffort: "low" | "medium" | "high";
  webSearch: boolean;
  createdAt: string;
}
export interface GatewayHistory {
  conversation: GatewayConversation;
  messages: GatewayMessage[];
  runs: Array<
    GatewayRun & {
      session: GatewayAgentSession | null;
      usage: Record<string, unknown> | null;
      tools: Record<string, unknown>[];
      events: GatewayRunEvent[];
    }
  >;
}
export interface GatewayRuntime {
  id: "codex" | "claude-code";
  name: string;
  backend: string;
  executable?: string;
  available: boolean;
  version: string;
  degradedReason?: string;
  supportsResume: boolean;
  supportsStructuredEvents: boolean;
}
export interface GatewayRoutingTarget {
  providerId?: string;
  modelId?: string;
  runtimeId?: string;
  weight?: number;
}
export interface GatewayRoutingPolicy {
  id: string;
  name: string;
  strategy: "fixed" | "capability" | "fallback" | "weighted";
  targets: GatewayRoutingTarget[];
  requirements: Partial<ModelCapabilities>;
  maxEstimatedCostUsd: number | null;
  maxConcurrency: number | null;
  enabled: boolean;
  createdAt: string;
  updatedAt: string;
}
export interface GatewayRouteDecision {
  mode: "manual" | "automatic";
  policyId?: string;
  selected: GatewayRoutingTarget;
  candidates: Array<
    GatewayRoutingTarget & { eligible: boolean; reason: string }
  >;
  reason: string;
}
export interface GatewayExecutionLease {
  id: string;
  runId: string;
  conversationId?: string;
  sessionId?: string | null;
  ticketId: number;
  role: "primary" | "specialist" | "aggregation";
  specialistKey: string | null;
  parentLeaseId: string | null;
  state:
    | "pending"
    | "leased"
    | "running"
    | "completed"
    | "failed"
    | "cancelled"
    | "expired";
  idempotencyKey: string;
  attempt: number;
  priority: number;
  leasedBy: string | null;
  leaseExpiresAt: string | null;
  createdAt: string;
  updatedAt: string;
  completedAt: string | null;
}

/** A request an agent is blocked on, with enough context to open the conversation it belongs to. */
export interface WaitingAgentInput {
  id: string;
  sessionId: string;
  requestId: string;
  prompt: string;
  kind: string;
  metadata: Record<string, unknown>;
  sensitive: boolean;
  createdAt: string;
  runtimeId: string;
  sessionStatus: string;
  runId: string;
  conversationId: string;
  conversationTitle: string;
  ticketId: number | null;
}

/** Who is steering an agent session. Null when nobody is, which means the next person to speak takes it. */
export interface SessionHolder {
  sessionId: string;
  memberId: string;
  displayName: string;
  claimedAt: string;
  heartbeatAt: string;
  stale: boolean;
}
