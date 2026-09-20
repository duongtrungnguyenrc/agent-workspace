export type Id = string;
export type Timestamp = string;

export type ProviderProtocol =
  "openai-compatible" | "anthropic-compatible" | "custom";
export type AgentRuntimeKind = "codex" | "claude-code" | "custom";
export type RouteMode = "manual" | "automatic";

export type ModelCapabilities = {
  contextWindow: number;
  maxOutputTokens?: number;
  streaming: boolean;
  tools: boolean;
  vision: boolean;
  reasoning: boolean;
};

export type CredentialReference = {
  id: Id;
  label: string;
  present: boolean;
  updatedAt: Timestamp;
};

/**
 * How a provider reaches an agent runtime. The runtimes are CLIs and SDKs that read their endpoint and credential
 * from the environment, exactly as the Claude and Codex editor extensions launch them, so a provider says which
 * variables carry its base URL and secret. A proxy or router in front of several vendors is just a provider whose
 * endpoint, credential, and variable names differ from the vendor defaults.
 */
/** How a runtime that selects its endpoint by configuration, such as Codex, should talk to this provider. */
export type ProviderWireApi = "chat" | "responses";

/**
 * Where the agent's credentials come from. `credential` injects a key from the vault. `account` uses the sign-in the
 * runtime already has on this machine, which is how a Claude subscription is used without an API key.
 */
export type ProviderAuthMode = "credential" | "account";

export type ProviderRuntimeEnv = {
  baseUrlVar: string;
  authVar: string;
  wireApi: ProviderWireApi;
  auth: ProviderAuthMode;
  /**
   * Extra variables the runtime needs, by name, each holding the id of a vault credential.
   *
   * Never a value. A provider's configuration used to carry free text here, which meant anything typed into it —
   * an organisation id, a routing profile, and in practice sooner or later a key — sat in the database in the
   * clear. The vault is the one place secrets live, and there is no way to tell, from outside, which of these a
   * given deployment considers a secret. So all of them go there.
   */
  extra: Record<string, string>;
};

export type ProviderDefinition = {
  id: Id;
  name: string;
  protocol: ProviderProtocol;
  baseUrl: string;
  credentialRef?: CredentialReference;
  timeoutMs: number;
  runtimeEnv: ProviderRuntimeEnv;
  enabled: boolean;
};

export type ModelDefinition = {
  id: Id;
  providerId: Id;
  upstreamId: string;
  displayName: string;
  capabilities: ModelCapabilities;
  pricing?: {
    currency: "USD";
    inputPerMillion: number;
    outputPerMillion: number;
    cachedInputPerMillion?: number;
  };
  enabled: boolean;
};

export type ProviderHealth = {
  status: "unknown" | "healthy" | "degraded" | "unavailable";
  checkedAt?: Timestamp;
  latencyMs?: number;
  error?: string;
};

export type RouteAlias = {
  id: Id;
  name: string;
  modelId: Id;
  description: string;
  enabled: boolean;
};

export type RouteTarget = {
  providerId: Id;
  modelId: Id;
  weight?: number;
};

export type RoutingPolicy = {
  id: Id;
  name: string;
  strategy: "fixed" | "capability" | "fallback" | "weighted";
  targets: RouteTarget[];
  requirements?: Partial<ModelCapabilities>;
  maxEstimatedCostUsd?: number;
  enabled: boolean;
};

export type RouteSelection = {
  mode: RouteMode;
  requestedModel?: Id;
  requestedPolicy?: Id;
  providerId: Id;
  modelId: Id;
  candidates: Array<{
    providerId: Id;
    modelId: Id;
    eligible: boolean;
    reason: string;
  }>;
  reason: string;
};

export type WorkspacePermission = {
  root: string;
  mode: "read-only" | "workspace-write" | "full-workspace";
  network: "restricted" | "enabled";
  approval: "untrusted" | "on-failure" | "on-request" | "never";
};

export type AgentRuntimeDefinition = {
  id: Id;
  name: string;
  kind: AgentRuntimeKind;
  executable: string;
  enabled: boolean;
  supportsResume: boolean;
  supportsStructuredEvents: boolean;
};

export type Usage = {
  inputTokens: number;
  outputTokens: number;
  cachedInputTokens: number;
  totalTokens: number;
  estimatedCostUsd?: number;
  final: boolean;
};

export type GatewayRequest = {
  id: Id;
  conversationId?: Id;
  ticketId?: number;
  route: { mode: "manual"; modelId: Id } | { mode: "automatic"; policyId: Id };
  messages: Array<{
    role: "system" | "user" | "assistant" | "tool";
    content: string;
  }>;
  tools?: Array<{
    name: string;
    description: string;
    inputSchema: Record<string, unknown>;
  }>;
  stream: true;
};

export type AgentSessionRequest = {
  id: Id;
  runtimeId: Id;
  conversationId: Id;
  ticketId?: number;
  workspace: WorkspacePermission;
  route?: GatewayRequest["route"];
  prompt: string;
  context: {
    instructionFiles: string[];
    skills: string[];
    workflow?: { name: string; stage: string };
  };
};

export type ToolActivity = {
  id: Id;
  name: string;
  status: "requested" | "running" | "completed" | "failed" | "cancelled";
  summary: string;
  startedAt?: Timestamp;
  completedAt?: Timestamp;
};

type EventBase = {
  sequence: number;
  at: Timestamp;
  runId: Id;
  conversationId?: Id;
  sessionId?: Id;
};

export type GatewayEvent =
  | (EventBase & { type: "run.status"; status: string; reason?: string })
  | (EventBase & { type: "route.selected"; selection: RouteSelection })
  | (EventBase & {
      type: "output.delta";
      channel: "answer" | "reasoning" | "stdout" | "stderr";
      delta: string;
    })
  | (EventBase & {
      type: "input.requested";
      requestId: Id;
      prompt: string;
      sensitive: boolean;
    })
  | (EventBase & { type: "tool.activity"; activity: ToolActivity })
  | (EventBase & { type: "workspace.changed"; paths: string[] })
  | (EventBase & { type: "usage.updated"; usage: Usage })
  | (EventBase & {
      type: "run.error";
      code: string;
      message: string;
      retryable: boolean;
    })
  | (EventBase & { type: "run.completed"; usage: Usage; finishReason: string });

export type GatewayErrorCode =
  | "authentication_required"
  | "credential_unavailable"
  | "provider_unavailable"
  | "model_unavailable"
  | "route_not_found"
  | "capability_mismatch"
  | "budget_exceeded"
  | "concurrency_limited"
  | "workspace_invalid"
  | "permission_denied"
  | "runtime_unavailable"
  | "runtime_interrupted"
  | "upstream_timeout"
  | "upstream_rate_limited"
  | "upstream_error"
  | "cancelled"
  | "invalid_request"
  | "internal_error";

export type PublicGatewayError = {
  code: GatewayErrorCode;
  message: string;
  retryable: boolean;
  providerId?: Id;
  modelId?: Id;
  runId?: Id;
};
