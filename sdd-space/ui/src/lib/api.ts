import type { RuntimeLog } from "./runtime-logs";
import type {
  ActivityCollection,
  BranchHistoryResponse,
  DeleteResult,
  TicketCollection,
  TicketDetail,
} from "../types/kanban";
import type {
  InstructionCollection,
  InstructionDocument,
  InstructionName,
  MarketplaceCollection,
  MarketplaceInstall,
  MarketplaceListing,
  MarketplaceSource,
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
async function request<T>(path: string, options?: RequestInit): Promise<T> {
  const response = await fetch(path, options);
  let data;
  try {
    data = await response.json();
  } catch (error) {
    if (options?.signal?.aborted) throw error;
    throw new Error(
      `Workspace API returned an invalid response (HTTP ${response.status}). Check that the server is running.`,
    );
  }
  if (!response.ok) {
    if (response.status === 401 && path !== "/api/security/status" && path !== "/api/security/login") {
      window.dispatchEvent(new Event("sdd-space:unauthorized"));
    }
    throw new Error(data?.error || response.statusText);
  }
  return data as T;
}

function post<T>(path: string, body?: unknown): Promise<T> {
  return request<T>(path, {
    method: "POST",
    headers: body !== undefined ? { "content-type": "application/json" } : undefined,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
}

export const api = {
  ticketWorkflowRun: (id: number, signal: AbortSignal) =>
    request<{ id: string } | null>(`/api/tickets/${id}/workflow-run`, { signal }),
  decideWorkflowGate: (id: string, gate_id: number, target_ref: string, decision: "approve" | "reject") =>
    post<{ id: number; name: string; state: string; target_ref: string }>(
      `/api/workflow-runs/${id}/gates`, { gate_id, target_ref, decision },
    ),
  runtimeLogDetail: (id: number, signal: AbortSignal) =>
    request<{ output: unknown }>(`/api/runtime/logs/${id}`, { signal }),
  runtimeLogs: (after: number, signal: AbortSignal) =>
    request<{ events: RuntimeLog[]; truncated: boolean }>(`/api/runtime/logs?after=${after}`, { signal }),
  securityStatus: async () => {
    const status = await request<SecurityStatus>("/api/security/status");
    if (
      typeof status?.authenticated !== "boolean" ||
      typeof status.authenticationRequired !== "boolean" ||
      typeof status.lanEnabled !== "boolean" ||
      status.authenticated === status.authenticationRequired
    )
      throw new Error("Workspace API returned an invalid security status.");
    return status;
  },
  login: async (password: string) => {
    const session = await post<{ authenticated: boolean; expiresAt?: string }>("/api/security/login", { password });
    if (session?.authenticated !== true) throw new Error("Workspace API did not confirm authentication.");
    return session;
  },
  tickets: () => request<TicketCollection>("/api/tickets"),
  ticketHistory: (ids: readonly number[], signal?: AbortSignal) =>
    request<BranchHistoryResponse>(`/api/tickets/history?ids=${ids.join(",")}`, { signal }),
  activity: (params: { limit?: number; before?: number | null } = {}) => {
    const search = new URLSearchParams();
    if (params.limit) search.set("limit", String(params.limit));
    if (params.before) search.set("before", String(params.before));
    const query = search.toString();
    return request<ActivityCollection>(`/api/activity${query ? `?${query}` : ""}`);
  },
  ticket: (id: number) => request<TicketDetail>(`/api/tickets/${id}`),
  createTicket: (body: Record<string, FormDataEntryValue>) => post<TicketDetail>("/api/tickets", body),
  updateTicket: (id: number, body: Record<string, FormDataEntryValue | string>) =>
    post<TicketDetail>(`/api/tickets/${id}/update`, body),
  deleteTicket: (id: number, cascade: boolean) => post<DeleteResult>(`/api/tickets/${id}/delete`, { cascade }),
  action: (id: number, action: string, body?: Record<string, unknown>) =>
    post<TicketDetail>(`/api/tickets/${id}/${action}`, body),
  moveTicket: (id: number, status: string) => post<TicketDetail>(`/api/tickets/${id}/move`, { status }),

  /** What a trigger character offers: files from the session's workspace, plus the skills, workflows and tickets of the repository. */
  workspace: () => request<WorkspaceStatus>("/api/workspace"),
  acknowledgeWorkspace: () => post<WorkspaceStatus>("/api/workspace/ack", {}),
  instructions: () => request<InstructionCollection>("/api/instructions"),
  saveInstruction: (name: InstructionName, content: string, expectedHash: string) =>
    post<InstructionDocument>(`/api/instructions/${name}`, {
      content,
      expected_hash: expectedHash,
    }),

  skills: () => request<SkillCollection>("/api/skills"),
  marketplace: () => request<MarketplaceCollection>("/api/marketplace"),
  addMarketplace: (body: { url: string; name?: string; ref?: string; path?: string }) =>
    post<MarketplaceSource>("/api/marketplace/sources", body),
  removeMarketplace: (id: string) =>
    request<{ removed: true; id: string }>(`/api/marketplace/sources/${encodeURIComponent(id)}`, { method: "DELETE" }),
  // Browsing clones or fetches the repository, so it is a POST and can take a moment.
  browseMarketplace: (id?: string) => post<MarketplaceListing[]>("/api/marketplace/browse", id ? { id } : {}),
  installMarketplaceSkill: (body: { id: string; entry: string; as?: string; force?: boolean }) =>
    post<MarketplaceInstall>("/api/marketplace/install", body),
  updateMarketplaceSkill: (name: string) => post<MarketplaceInstall>("/api/marketplace/update", { name }),
  skill: (name: string) => request<SkillDetail>(`/api/skills/${encodeURIComponent(name)}`),
  createSkill: (body: { name: string; description: string; title?: string }) => post<SkillDetail>("/api/skills", body),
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
    post<{ deleted: true; name: string }>(`/api/skills/${encodeURIComponent(name)}/delete`, { force }),

  workflows: () => request<WorkflowCollection>("/api/workflows"),
  workflow: (name: string) => request<Workflow>(`/api/workflows/${encodeURIComponent(name)}`),
  createWorkflow: (body: { name: string; title?: string; description?: string; copy_from?: string }) =>
    post<Workflow>("/api/workflows", body),
  saveWorkflow: (name: string, body: WorkflowInput) =>
    post<Workflow & { drift: WorkflowDrift[] }>(`/api/workflows/${encodeURIComponent(name)}`, body),
  setDefaultWorkflow: (name: string) => post<Workflow>(`/api/workflows/${encodeURIComponent(name)}/default`, {}),
  deleteWorkflow: (name: string) =>
    post<{ deleted: true; name: string }>(`/api/workflows/${encodeURIComponent(name)}/delete`, {}),
};
