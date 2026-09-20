import type {
  ActivityCollection,
  DeleteResult,
  TicketCollection,
  TicketDetail,
} from "../types/kanban";
import type {
  CoworkStatus,
  CoworkMessage,
  CoworkPart,
  AssistSuggestion,
  WorkflowTelemetry,
  CredentialMetadata,
  InstructionCollection,
  InstructionDocument,
  InstructionName,
  MarketplaceCollection,
  MarketplaceInstall,
  MarketplaceListing,
  MarketplaceSource,
  DiscoverySettings,
  PeerInvite,
  PeerSettings,
  TicketCowork,
  WorkspacePeer,
  SecuritySettings,
  TunnelSettings,
  TunnelState,
  WorkspaceIdentity,
  WorkspaceInvite,
  WorkspaceMember,
  WorkspaceMention,
  SecurityStatus,
  SkillAgent,
  SkillCollection,
  SkillDetail,
  Workflow,
  WorkflowCollection,
  WorkflowDrift,
  WorkflowInput,
  WorkspaceStatus,
} from "../types/workspace";
import type {
  GatewayAgentSession,
  GatewayConversation,
  GatewayExecutionLease,
  GatewayHistory,
  GatewayInputRequest,
  GatewayMessage,
  GatewayModel,
  GatewayProvider,
  GatewayRegistry,
  GatewayRouteAlias,
  GatewayRouteDecision,
  GatewayRoutingPolicy,
  GatewayRun,
  GatewayRunEvent,
  GatewayRuntime,
  SessionHolder,
  GatewayWorkspace,
  ModelInput,
  ProviderInput,
  RouteAliasInput,
  WaitingAgentInput,
} from "../types/gateway";

async function request<T>(path: string, options?: RequestInit): Promise<T> {
  const response = await fetch(path, options);
  const data = await response.json();
  if (!response.ok) {
    if (
      response.status === 401 &&
      path !== "/api/security/status" &&
      path !== "/api/security/login"
    ) {
      window.dispatchEvent(new Event("vibe-kanban:unauthorized"));
    }
    throw new Error(data.error || response.statusText);
  }
  return data as T;
}

function post<T>(path: string, body?: unknown): Promise<T> {
  return request<T>(path, {
    method: "POST",
    headers:
      body !== undefined ? { "content-type": "application/json" } : undefined,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
}

export const api = {
  securityStatus: () => request<SecurityStatus>("/api/security/status"),

  tunnel: () => request<TunnelSettings>("/api/tunnel"),
  discovery: () => request<DiscoverySettings>("/api/discovery"),

  peers: () => request<PeerSettings>("/api/peers"),
  ticketCowork: (ticketId: number) =>
    request<TicketCowork[]>(`/api/tickets/${ticketId}/cowork`),
  /** Invitations other workspaces have sent here, whether or not we are paired with them. */
  coworkInvitations: () => request<TicketCowork[]>("/api/cowork"),
  /**
   * Asking an agent which half of the work is whose.
   *
   * It writes the answer into the shared plan and says why in the conversation, so both sides see the division
   * rather than being handed it. Either side can then change or drop a part.
   */
  divideCowork: (ticketId: number) =>
    post<{ parts: { title: string; ownerCode: string; focus: string }[]; reason: string }>(
      `/api/tickets/${ticketId}/cowork/divide`,
      {},
    ),
  /** A co-work code for a ticket, to hand over by other means. Shown once; nothing keeps it. */
  coworkCode: (ticketId: number) =>
    post<{ joinCode: string }>(`/api/tickets/${ticketId}/cowork/code`, {}),
  /**
   * Taking up an invitation. Their workspace is asked what the work is and a ticket for it is written here —
   * this workspace's own, worked by its own agent. Nobody visits anybody.
   */
  acceptCowork: (id: string) =>
    post<{ cowork: TicketCowork; ticket: { id: number; title: string } }>(
      `/api/cowork/${encodeURIComponent(id)}/accept`,
      {},
    ),
  /** Saying something into the shared conversation, which puts it in front of the other side too. */
  coworkSay: (id: string, body: string, kind?: CoworkMessage["kind"]) =>
    post<CoworkMessage>(`/api/cowork/${encodeURIComponent(id)}/say`, {
      body,
      kind,
    }),
  /** Handing over the part of the work this side decided is theirs. */
  coworkAssign: (id: string, part: string, status?: CoworkStatus) =>
    post<TicketCowork>(`/api/cowork/${encodeURIComponent(id)}/part`, {
      part,
      status,
    }),
  /** The work divided. Whoever writes a part says whose it is; it reaches the other side at once. */
  saveCoworkPart: (
    id: string,
    part: {
      partId?: string;
      ownerCode: string;
      title: string;
      status?: CoworkPart["status"];
      progress?: number;
    },
  ) =>
    post<CoworkPart>(`/api/cowork/${encodeURIComponent(id)}/parts`, part),
  removeCoworkPart: (id: string, partId: string) =>
    post<{ deleted: true }>(
      `/api/cowork/${encodeURIComponent(id)}/parts/${encodeURIComponent(partId)}/remove`,
      {},
    ),
  /** Letting go of a co-worker, so the same workspace can be asked again from scratch. */
  dropCowork: (id: string) =>
    post<{ dropped: true; peerName: string }>(
      `/api/cowork/${encodeURIComponent(id)}/drop`,
      {},
    ),
  setCoworkStatus: (id: string, status: CoworkStatus) =>
    post<TicketCowork>(`/api/cowork/${encodeURIComponent(id)}/status`, {
      status,
    }),
  // A secret good for this ticket's co-work endpoints — not an invitation into this workspace.
  inviteToCowork: (
    ticketId: number,
    peerUrl: string,
    part?: string,
    peerName?: string,
    peerCode?: string,
  ) =>
    post<TicketCowork>(`/api/tickets/${ticketId}/cowork/invite`, {
      peerUrl,
      part,
      peerName,
      peerCode,
    }),
  createPeerInvite: (label?: string) =>
    post<PeerInvite & { token: string }>("/api/peers/invite", { label }),
  revokePeerInvite: (id: string) =>
    post<{ revoked: boolean }>(
      `/api/peers/invite/${encodeURIComponent(id)}/revoke`,
      {},
    ),
  pairWithPeer: (url: string, token: string) =>
    post<WorkspacePeer>("/api/peers/pair", { url, token }),
  revokePeer: (id: string) =>
    post<{ revoked: boolean; name?: string }>(
      `/api/peers/${encodeURIComponent(id)}/revoke`,
      {},
    ),
  saveDiscovery: (body: { name?: string; enabled?: boolean }) =>
    post<DiscoverySettings>("/api/discovery", body),
  startTunnel: (provider: string, url?: string) =>
    post<TunnelState>("/api/tunnel/start", { provider, url }),
  stopTunnel: () => post<TunnelState>("/api/tunnel/stop", {}),
  // Answers as soon as the download starts; how it is going arrives on the socket as `tunnel:install`.
  installTunnelProvider: (provider: string) =>
    post<{ started: true; provider: string }>("/api/tunnel/install", {
      provider,
    }),
  uninstallTunnelProvider: (provider: string) =>
    post<{ removed: boolean }>("/api/tunnel/uninstall", { provider }),

  identity: () => request<WorkspaceIdentity>("/api/members/me"),
  mentions: () => request<WorkspaceMention[]>("/api/mentions"),
  readMentions: () => post<{ read: number }>("/api/mentions/read", {}),
  resolveMention: (id: string) =>
    post<WorkspaceMention>(
      `/api/mentions/${encodeURIComponent(id)}/resolve`,
      {},
    ),
  handoffTicket: (ticketId: number, to: string, note?: string) =>
    post<{ handedTo: string; memberId: string }>(
      `/api/tickets/${ticketId}/handoff`,
      {
        to,
        note,
      },
    ),
  members: (includeRevoked = false) =>
    request<WorkspaceMember[]>(
      `/api/members${includeRevoked ? "?all=true" : ""}`,
    ),
  renameMember: (id: string, name: string) =>
    post<WorkspaceMember>(`/api/members/${encodeURIComponent(id)}/rename`, {
      name,
    }),
  revokeMember: (id: string) =>
    post<{ revoked: boolean; id: string; sessions?: number }>(
      `/api/members/${encodeURIComponent(id)}/revoke`,
      {},
    ),
  invites: () => request<WorkspaceInvite[]>("/api/invites"),
  // The token comes back exactly once, in this response.
  createInvite: (body: {
    role: "editor" | "viewer";
    label?: string;
    expires?: string;
    max_uses?: number;
    ticket_id?: number;
    scope?: "workspace" | "ticket";
  }) => post<WorkspaceInvite>("/api/invites", body),
  revokeInvite: (id: string) =>
    post<{ revoked: boolean; id: string }>(
      `/api/invites/${encodeURIComponent(id)}/revoke`,
      {},
    ),
  join: (token: string, displayName: string) =>
    post<{ member: WorkspaceMember; landing: string; expiresAt: string }>(
      "/api/members/join",
      { token, displayName },
    ),
  login: (password: string) =>
    post<{ authenticated: boolean; expiresAt?: string }>(
      "/api/security/login",
      { password },
    ),
  securitySettings: () => request<SecuritySettings>("/api/security/settings"),
  saveSecuritySettings: (body: {
    password?: string;
    lanEnabled?: boolean;
    bindHost?: string;
    sessionTtlHours?: number;
    allowedOrigins?: string[];
  }) =>
    post<{
      saved: true;
      /** The listener is moving to `host`; this connection is about to be closed by that move. */
      moving: boolean;
      host: string | null;
      lanUrl: string | null;
      restartRequired: boolean;
    }>("/api/security/settings", body),
  logout: () => post<{ authenticated: false }>("/api/security/logout", {}),
  revokeSession: (id: string) =>
    post<{ revoked: boolean; id: string }>(
      `/api/security/sessions/${encodeURIComponent(id)}/revoke`,
      {},
    ),
  saveCredential: (body: { id?: string; label: string; secret: string }) =>
    post<CredentialMetadata>("/api/credentials", body),
  testCredential: (id: string) =>
    post<{ ok: boolean; checkedAt: string }>(
      `/api/credentials/${encodeURIComponent(id)}/test`,
      {},
    ),
  deleteCredential: (id: string) =>
    request<{ deleted: true; id: string }>(
      `/api/credentials/${encodeURIComponent(id)}`,
      { method: "DELETE" },
    ),
  rotateCredentials: () =>
    post<{ rotated: true; credentialCount: number }>(
      "/api/credentials/rotate",
      {},
    ),
  gatewayRegistry: () => request<GatewayRegistry>("/api/gateway/registry"),
  saveProvider: (body: ProviderInput) =>
    post<GatewayProvider>("/api/gateway/providers", body),
  updateProvider: (id: string, body: Partial<ProviderInput>) =>
    request<GatewayProvider>(
      `/api/gateway/providers/${encodeURIComponent(id)}`,
      {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      },
    ),
  deleteProvider: (id: string) =>
    request<{ deleted: true; id: string }>(
      `/api/gateway/providers/${encodeURIComponent(id)}`,
      { method: "DELETE" },
    ),
  upstreamModels: (id: string) =>
    request<
      Array<{
        id: string;
        displayName: string;
        contextWindow: number | null;
        ownedBy: string;
        imported: boolean;
      }>
    >(`/api/gateway/providers/${encodeURIComponent(id)}/upstream-models`),
  probeProvider: (id: string) =>
    post<GatewayProvider>(
      `/api/gateway/providers/${encodeURIComponent(id)}/health`,
      {},
    ),
  saveModel: (body: ModelInput) =>
    post<GatewayModel>("/api/gateway/models", body),
  updateModel: (id: string, body: Partial<ModelInput>) =>
    request<GatewayModel>(`/api/gateway/models/${encodeURIComponent(id)}`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    }),
  deleteModel: (id: string) =>
    request<{ deleted: true; id: string }>(
      `/api/gateway/models/${encodeURIComponent(id)}`,
      { method: "DELETE" },
    ),
  saveRouteAlias: (body: RouteAliasInput) =>
    post<GatewayRouteAlias>("/api/gateway/routes", body),
  updateRouteAlias: (id: string, body: Partial<RouteAliasInput>) =>
    request<GatewayRouteAlias>(
      `/api/gateway/routes/${encodeURIComponent(id)}`,
      {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      },
    ),
  deleteRouteAlias: (id: string) =>
    request<{ deleted: true; id: string }>(
      `/api/gateway/routes/${encodeURIComponent(id)}`,
      { method: "DELETE" },
    ),
  resolveGatewayModel: (name: string) =>
    request<{
      requested: string;
      route?: GatewayRouteAlias;
      model: GatewayModel;
      provider: GatewayProvider;
    }>(`/api/gateway/resolve/${encodeURIComponent(name)}`),
  conversations: () =>
    request<GatewayConversation[]>("/api/gateway/conversations"),
  createConversation: (body: { title?: string; ticketId?: number }) =>
    post<GatewayConversation>("/api/gateway/conversations", body),
  updateConversation: (
    id: string,
    body: Partial<Pick<GatewayConversation, "title" | "ticketId" | "archived">>,
  ) =>
    request<GatewayConversation>(
      `/api/gateway/conversations/${encodeURIComponent(id)}`,
      {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      },
    ),
  conversationHistory: (id: string, after = 0) =>
    request<GatewayHistory>(
      `/api/gateway/conversations/${encodeURIComponent(id)}/history?after=${after}`,
    ),
  appendMessage: (
    conversationId: string,
    body: {
      runId?: string;
      role: GatewayMessage["role"];
      content: string;
      metadata?: Record<string, unknown>;
    },
  ) =>
    post<GatewayMessage>(
      `/api/gateway/conversations/${encodeURIComponent(conversationId)}/messages`,
      body,
    ),
  selectGatewayWorkspace: (
    body: Omit<GatewayWorkspace, "id" | "createdAt"> & { id?: string },
  ) => post<GatewayWorkspace>("/api/gateway/workspaces", body),
  gatewayWorkspace: (id: string) =>
    request<GatewayWorkspace>(
      `/api/gateway/workspaces/${encodeURIComponent(id)}`,
    ),
  startGatewayRun: (
    body: Partial<GatewayRun> &
      Pick<GatewayRun, "conversationId" | "kind"> & {
        idempotencyKey?: string;
        contextSnapshot?: Record<string, unknown>;
      },
  ) => post<GatewayRun>("/api/gateway/runs", body),
  gatewayRun: (id: string) =>
    request<GatewayRun>(`/api/gateway/runs/${encodeURIComponent(id)}`),
  gatewayRunEvents: (id: string, after = 0) =>
    request<GatewayRunEvent[]>(
      `/api/gateway/runs/${encodeURIComponent(id)}/events?after=${after}`,
    ),
  appendGatewayRunEvent: (
    id: string,
    type: string,
    payload: Record<string, unknown>,
  ) =>
    post<GatewayRunEvent>(
      `/api/gateway/runs/${encodeURIComponent(id)}/events`,
      { type, payload },
    ),
  transitionGatewayRun: (id: string, status: string) =>
    post<GatewayRun>(`/api/gateway/runs/${encodeURIComponent(id)}/transition`, {
      status,
    }),
  cancelGatewayRun: (id: string) =>
    post<GatewayRun>(`/api/gateway/runs/${encodeURIComponent(id)}/cancel`, {}),
  retryGatewayRun: (id: string, body: { idempotencyKey?: string } = {}) =>
    post<GatewayRun>(`/api/gateway/runs/${encodeURIComponent(id)}/retry`, body),
  startAgentSession: (body: {
    runId: string;
    runtimeId: string;
    workspaceId: string;
    resumeId?: string;
  }) => post<GatewayAgentSession>("/api/gateway/sessions", body),
  agentSession: (id: string) =>
    request<GatewayAgentSession>(
      `/api/gateway/sessions/${encodeURIComponent(id)}`,
    ),
  waitingAgentInputs: () =>
    request<WaitingAgentInput[]>("/api/gateway/inputs/waiting"),
  workspaceFiles: (workspaceId: string, query: string) =>
    request<string[]>(
      `/api/gateway/workspaces/${encodeURIComponent(workspaceId)}/files?q=${encodeURIComponent(query)}&limit=30`,
    ),
  saveWorkspaceAttachment: (
    workspaceId: string,
    body: { contentType: string; data: string; name?: string },
  ) =>
    post<{ path: string; bytes: number; name: string }>(
      `/api/gateway/workspaces/${encodeURIComponent(workspaceId)}/attachments`,
      body,
    ),
  pendingAgentInputs: (sessionId: string) =>
    request<GatewayInputRequest[]>(
      `/api/gateway/sessions/${encodeURIComponent(sessionId)}/inputs`,
    ),
  answerAgentInput: (
    sessionId: string,
    requestId: string,
    response: string | Record<string, unknown>,
  ) =>
    post(
      `/api/gateway/sessions/${encodeURIComponent(sessionId)}/inputs/${encodeURIComponent(requestId)}`,
      { response },
    ),
  gatewayRuntimes: () => request<GatewayRuntime[]>("/api/gateway/runtimes"),
  activeGatewayRuntimes: () =>
    request<GatewayAgentSession[]>("/api/gateway/runtimes/active"),
  launchGatewayRuntime: (
    sessionId: string,
    body: { prompt: string; model?: string; resumeId?: string },
  ) =>
    post<GatewayAgentSession>(
      `/api/gateway/sessions/${encodeURIComponent(sessionId)}/launch`,
      body,
    ),
  sessionControl: (sessionId: string) =>
    request<{
      holder: SessionHolder | null;
      last: SessionHolder | null;
      idleMs: number | null;
    }>(`/api/gateway/sessions/${encodeURIComponent(sessionId)}/control`),
  claimSession: (sessionId: string, force = false) =>
    post<{
      ok: boolean;
      holder: SessionHolder | null;
      takenFrom?: SessionHolder | null;
    }>(`/api/gateway/sessions/${encodeURIComponent(sessionId)}/claim`, {
      force,
    }),
  heartbeatSession: (sessionId: string) =>
    post<{ ok: boolean; holder: SessionHolder | null }>(
      `/api/gateway/sessions/${encodeURIComponent(sessionId)}/heartbeat`,
      {},
    ),
  releaseSession: (sessionId: string) =>
    post<{ released: boolean }>(
      `/api/gateway/sessions/${encodeURIComponent(sessionId)}/release`,
      {},
    ),
  sendGatewayRuntimeInput: (sessionId: string, input: string) =>
    post<{ delivered: true }>(
      `/api/gateway/sessions/${encodeURIComponent(sessionId)}/runtime-input`,
      { input },
    ),
  cancelGatewayRuntime: (sessionId: string) =>
    post<GatewayAgentSession>(
      `/api/gateway/sessions/${encodeURIComponent(sessionId)}/runtime-cancel`,
      {},
    ),
  gatewayPolicies: () =>
    request<GatewayRoutingPolicy[]>("/api/gateway/policies"),
  saveGatewayPolicy: (body: Partial<GatewayRoutingPolicy>) =>
    post<GatewayRoutingPolicy>("/api/gateway/policies", body),
  updateGatewayPolicy: (id: string, body: Partial<GatewayRoutingPolicy>) =>
    request<GatewayRoutingPolicy>(
      `/api/gateway/policies/${encodeURIComponent(id)}`,
      {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      },
    ),
  deleteGatewayPolicy: (id: string) =>
    request<{ deleted: true; id: string }>(
      `/api/gateway/policies/${encodeURIComponent(id)}`,
      { method: "DELETE" },
    ),
  previewGatewayRoute: (body: Record<string, unknown>) =>
    post<GatewayRouteDecision>("/api/gateway/routing/preview", body),
  gatewayRouteDecisions: (policyId?: string) =>
    request<
      Array<{
        runId: string;
        sequence: number;
        payload: GatewayRouteDecision;
        createdAt: string;
      }>
    >(
      `/api/gateway/routing/decisions${policyId ? `?policyId=${encodeURIComponent(policyId)}` : ""}`,
    ),
  gatewayProxyModels: () =>
    request<{
      object: "list";
      data: Array<{ id: string; object: "model"; owned_by: string }>;
    }>("/v1/models"),
  ticketExecutions: (ticketId: number) =>
    request<GatewayExecutionLease[]>(`/api/tickets/${ticketId}/executions`),
  dispatchTicket: (ticketId: number, body: Record<string, unknown>) =>
    post<{
      primary: GatewayExecutionLease;
      executions: GatewayExecutionLease[];
      idempotent: boolean;
    }>(`/api/tickets/${ticketId}/dispatch`, body),
  controlExecution: (
    id: string,
    action: "cancel" | "retry" | "resume" | "input",
    body: Record<string, unknown> = {},
  ) =>
    post<GatewayExecutionLease>(
      `/api/gateway/executions/${encodeURIComponent(id)}/${action}`,
      body,
    ),
  assistSuggestions: (
    subjectType: string,
    subjectId: string | number,
    kind?: string,
  ) =>
    request<{ available: boolean; suggestions: AssistSuggestion[] }>(
      `/api/assist?subjectType=${encodeURIComponent(subjectType)}&subjectId=${encodeURIComponent(String(subjectId))}${kind ? `&kind=${encodeURIComponent(kind)}` : ""}`,
    ),
  askAssist: (kind: string, body: Record<string, unknown>) =>
    post<AssistSuggestion>(`/api/assist/${encodeURIComponent(kind)}`, body),
  resolveAssist: (id: string, decision: "accept" | "dismiss") =>
    post<AssistSuggestion>(
      `/api/assist/${encodeURIComponent(id)}/${decision}`,
      {},
    ),
  workflowTelemetry: (since = 90) =>
    request<WorkflowTelemetry>(`/api/workflow-telemetry?since=${since}`),
  semanticSearch: (query: string, limit = 10) =>
    post<{
      available: boolean;
      matches: Array<{ ticketId: number; score: number }>;
    }>("/api/search/semantic", { query, limit }),
  duplicateTickets: (ticketId: number) =>
    post<{
      available: boolean;
      matches: Array<{
        ticketId: number;
        score: number;
        title?: string;
        status?: string;
      }>;
    }>("/api/search/duplicates", { ticketId }),
  gatewayOperations: () =>
    request<Record<string, any>>("/api/gateway/operations/summary"),
  saveGatewayLimit: (body: Record<string, unknown>) =>
    post<Record<string, unknown>>("/api/gateway/limits", body),
  deleteGatewayLimit: (id: string) =>
    request<{ deleted: true; id: string }>(
      `/api/gateway/limits/${encodeURIComponent(id)}`,
      { method: "DELETE" },
    ),
  cancelOperationsRun: (id: string) =>
    post<GatewayRun>(
      `/api/gateway/operations/runs/${encodeURIComponent(id)}/cancel`,
      {},
    ),
  previewRetention: (days: number) =>
    post<{ count: number }>("/api/gateway/operations/retention/preview", {
      days,
    }),
  applyRetention: (days: number) =>
    post<{ deletedConversations: number }>(
      "/api/gateway/operations/retention/apply",
      { days },
    ),
  tickets: () => request<TicketCollection>("/api/tickets"),
  activity: (params: { limit?: number; before?: number | null } = {}) => {
    const search = new URLSearchParams();
    if (params.limit) search.set("limit", String(params.limit));
    if (params.before) search.set("before", String(params.before));
    const query = search.toString();
    return request<ActivityCollection>(
      `/api/activity${query ? `?${query}` : ""}`,
    );
  },
  ticket: (id: number) => request<TicketDetail>(`/api/tickets/${id}`),
  createTicket: (body: Record<string, FormDataEntryValue>) =>
    post<TicketDetail>("/api/tickets", body),
  updateTicket: (
    id: number,
    body: Record<string, FormDataEntryValue | string>,
  ) => post<TicketDetail>(`/api/tickets/${id}/update`, body),
  deleteTicket: (id: number, cascade: boolean) =>
    post<DeleteResult>(`/api/tickets/${id}/delete`, { cascade }),
  action: (id: number, action: string, body?: Record<string, unknown>) =>
    post<TicketDetail>(`/api/tickets/${id}/${action}`, body),
  moveTicket: (id: number, status: string) =>
    post<TicketDetail>(`/api/tickets/${id}/move`, { status }),

  workspace: () => request<WorkspaceStatus>("/api/workspace"),
  acknowledgeWorkspace: () => post<WorkspaceStatus>("/api/workspace/ack", {}),
  instructions: () => request<InstructionCollection>("/api/instructions"),
  saveInstruction: (
    name: InstructionName,
    content: string,
    expectedHash: string,
  ) =>
    post<InstructionDocument>(`/api/instructions/${name}`, {
      content,
      expected_hash: expectedHash,
    }),

  skills: () => request<SkillCollection>("/api/skills"),
  marketplace: () => request<MarketplaceCollection>("/api/marketplace"),
  addMarketplace: (body: {
    url: string;
    name?: string;
    ref?: string;
    path?: string;
  }) => post<MarketplaceSource>("/api/marketplace/sources", body),
  removeMarketplace: (id: string) =>
    request<{ removed: true; id: string }>(
      `/api/marketplace/sources/${encodeURIComponent(id)}`,
      { method: "DELETE" },
    ),
  // Browsing clones or fetches the repository, so it is a POST and can take a moment.
  browseMarketplace: (id?: string) =>
    post<MarketplaceListing[]>("/api/marketplace/browse", id ? { id } : {}),
  installMarketplaceSkill: (body: {
    id: string;
    entry: string;
    as?: string;
    force?: boolean;
  }) => post<MarketplaceInstall>("/api/marketplace/install", body),
  updateMarketplaceSkill: (name: string) =>
    post<MarketplaceInstall>("/api/marketplace/update", { name }),
  skill: (name: string) =>
    request<SkillDetail>(`/api/skills/${encodeURIComponent(name)}`),
  createSkill: (body: { name: string; description: string; title?: string }) =>
    post<SkillDetail>("/api/skills", body),
  saveSkillFile: (name: string, path: string, content: string) =>
    post<SkillDetail>(`/api/skills/${encodeURIComponent(name)}/save`, {
      path,
      content,
    }),
  deleteSkillFile: (name: string, path: string) =>
    post<SkillDetail>(`/api/skills/${encodeURIComponent(name)}/delete-file`, {
      path,
    }),
  linkSkill: (name: string, links: Partial<Record<SkillAgent, boolean>>) =>
    post<SkillDetail>(`/api/skills/${encodeURIComponent(name)}/link`, links),
  setSkillWorkflow: (name: string, workflow: string | null) =>
    post<SkillDetail>(`/api/skills/${encodeURIComponent(name)}/workflow`, {
      workflow,
    }),
  deleteSkill: (name: string, force = false) =>
    post<{ deleted: true; name: string }>(
      `/api/skills/${encodeURIComponent(name)}/delete`,
      { force },
    ),

  workflows: () => request<WorkflowCollection>("/api/workflows"),
  workflow: (name: string) =>
    request<Workflow>(`/api/workflows/${encodeURIComponent(name)}`),
  createWorkflow: (body: {
    name: string;
    title?: string;
    description?: string;
    copy_from?: string;
  }) => post<Workflow>("/api/workflows", body),
  saveWorkflow: (name: string, body: WorkflowInput) =>
    post<Workflow & { drift: WorkflowDrift[] }>(
      `/api/workflows/${encodeURIComponent(name)}`,
      body,
    ),
  setDefaultWorkflow: (name: string) =>
    post<Workflow>(`/api/workflows/${encodeURIComponent(name)}/default`, {}),
  deleteWorkflow: (name: string) =>
    post<{ deleted: true; name: string }>(
      `/api/workflows/${encodeURIComponent(name)}/delete`,
      {},
    ),
};
