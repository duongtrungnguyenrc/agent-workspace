import type {
  Approval,
  AuthSession,
  Device,
  OrganizationSummary,
  Project,
  Run,
  RunEvent,
  RunQuestion,
  Workspace,
} from '../types/api';
import type { PermissionScope } from '@vibe-kanban-cloud/contracts';

const STORAGE_KEY = 'vibe-kanban-cloud.session';

export class ApiError extends Error {
  constructor(
    message: string,
    public readonly status: number,
    public readonly code?: string,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

/**
 * The one place the browser talks to the cloud.
 *
 * Centralizing it buys the thing the roadmap asks for by name: a single implementation of authentication,
 * refresh, and error handling, so a token that expired mid-session is retried once and transparently rather
 * than surfacing as a random failure in whichever component happened to be fetching.
 */
export class ApiClient {
  private session: AuthSession | null = null;

  private refreshing: Promise<void> | null = null;

  constructor(public readonly baseUrl: string) {
    this.session = this.readStoredSession();
  }

  get currentSession(): AuthSession | null {
    return this.session;
  }

  get accessToken(): string | null {
    return this.session?.accessToken ?? null;
  }

  private readStoredSession(): AuthSession | null {
    try {
      const raw = window.localStorage.getItem(STORAGE_KEY);

      return raw ? (JSON.parse(raw) as AuthSession) : null;
    } catch {
      // Private browsing, cleared storage, or a corrupt entry. Starting signed-out is always recoverable.
      return null;
    }
  }

  private storeSession(session: AuthSession | null): void {
    this.session = session;

    try {
      if (session) {
        window.localStorage.setItem(STORAGE_KEY, JSON.stringify(session));
      } else {
        window.localStorage.removeItem(STORAGE_KEY);
      }
    } catch {
      // Losing persistence costs the user a sign-in on reload, which is better than failing the request.
    }
  }

  async login(email: string, password: string): Promise<AuthSession> {
    const session = await this.request<AuthSession>('POST', '/auth/login', { email, password }, false);
    this.storeSession(session);

    return session;
  }

  async register(email: string, displayName: string, password: string): Promise<AuthSession> {
    const session = await this.request<AuthSession>(
      'POST',
      '/auth/register',
      { email, displayName, password },
      false,
    );
    this.storeSession(session);

    return session;
  }

  logout(): void {
    void this.request('POST', '/auth/logout', undefined).catch(() => undefined);
    this.storeSession(null);
  }

  /**
   * Refreshes at most once at a time.
   *
   * Without the shared promise, a page that fires five requests on mount would send five refreshes; with
   * rotation on the server, four of them would fail and sign the user out. The single-flight is not an
   * optimization here, it is what makes rotation usable.
   */
  private async refresh(): Promise<void> {
    if (!this.session) {
      throw new ApiError('Not signed in', 401);
    }

    this.refreshing ??= (async () => {
      try {
        const refreshed = await this.request<AuthSession>(
          'POST',
          '/auth/refresh',
          { refreshToken: this.session?.refreshToken },
          false,
        );
        this.storeSession(refreshed);
      } catch (error) {
        this.storeSession(null);
        throw error;
      } finally {
        this.refreshing = null;
      }
    })();

    await this.refreshing;
  }

  private async request<T>(
    method: string,
    path: string,
    body?: unknown,
    authenticated = true,
    retried = false,
  ): Promise<T> {
    const response = await fetch(`${this.baseUrl}${path}`, {
      method,
      headers: {
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        ...(authenticated && this.session
          ? { authorization: `Bearer ${this.session.accessToken}` }
          : {}),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });

    if (response.status === 401 && authenticated && !retried && this.session) {
      await this.refresh();

      return this.request<T>(method, path, body, authenticated, true);
    }

    if (!response.ok) {
      const detail = (await response.json().catch(() => null)) as
        | { message?: string; code?: string }
        | null;

      throw new ApiError(
        detail?.message ?? `Request failed (${response.status})`,
        response.status,
        detail?.code,
      );
    }

    return response.status === 204 ? (undefined as T) : ((await response.json()) as T);
  }

  listOrganizations(): Promise<OrganizationSummary[]> {
    return this.request('GET', '/organizations');
  }

  createOrganization(name: string): Promise<{ id: string }> {
    return this.request('POST', '/organizations', { name });
  }

  listProjects(organizationId: string): Promise<Project[]> {
    return this.request('GET', `/organizations/${organizationId}/projects`);
  }

  createProject(organizationId: string, name: string): Promise<Project> {
    return this.request('POST', `/organizations/${organizationId}/projects`, { name });
  }

  listDevices(organizationId: string): Promise<Device[]> {
    return this.request('GET', `/organizations/${organizationId}/devices`);
  }

  revokeDevice(organizationId: string, deviceId: string, reason: string): Promise<Device> {
    return this.request('POST', `/organizations/${organizationId}/devices/${deviceId}/revoke`, {
      reason,
    });
  }

  listWorkspaces(organizationId: string, projectId: string): Promise<Workspace[]> {
    return this.request('GET', `/organizations/${organizationId}/projects/${projectId}/workspaces`);
  }

  createWorkspace(
    organizationId: string,
    projectId: string,
    displayName: string,
  ): Promise<Workspace> {
    return this.request('POST', `/organizations/${organizationId}/projects/${projectId}/workspaces`, {
      displayName,
    });
  }

  listApprovals(organizationId: string, projectId: string): Promise<Approval[]> {
    return this.request('GET', `/organizations/${organizationId}/projects/${projectId}/approvals`);
  }

  requestApproval(
    organizationId: string,
    projectId: string,
    planText: string,
    requestedPermission: PermissionScope,
  ): Promise<Approval> {
    return this.request('POST', `/organizations/${organizationId}/projects/${projectId}/approvals`, {
      planText,
      requestedPermission,
    });
  }

  decideApproval(
    organizationId: string,
    approvalId: string,
    decision: 'approved' | 'rejected',
  ): Promise<Approval> {
    return this.request('POST', `/organizations/${organizationId}/approvals/${approvalId}/decision`, {
      decision,
    });
  }

  listRuns(organizationId: string, projectId: string): Promise<Run[]> {
    return this.request('GET', `/organizations/${organizationId}/projects/${projectId}/runs`);
  }

  createRun(
    organizationId: string,
    projectId: string,
    body: {
      workspaceId: string;
      runtime: string;
      prompt: string;
      permission: PermissionScope;
      approvalId?: string;
    },
  ): Promise<Run> {
    return this.request('POST', `/organizations/${organizationId}/projects/${projectId}/runs`, body);
  }

  getRun(organizationId: string, runId: string): Promise<Run> {
    return this.request('GET', `/organizations/${organizationId}/runs/${runId}`);
  }

  listRunEvents(organizationId: string, runId: string, after: number): Promise<RunEvent[]> {
    return this.request('GET', `/organizations/${organizationId}/runs/${runId}/events?after=${after}`);
  }

  listRunQuestions(organizationId: string, runId: string): Promise<RunQuestion[]> {
    return this.request('GET', `/organizations/${organizationId}/runs/${runId}/questions`);
  }

  answerRun(
    organizationId: string,
    runId: string,
    requestId: string,
    text: string,
  ): Promise<Run> {
    return this.request('POST', `/organizations/${organizationId}/runs/${runId}/answer`, {
      requestId,
      text,
    });
  }

  cancelRun(organizationId: string, runId: string, reason: string): Promise<Run> {
    return this.request('POST', `/organizations/${organizationId}/runs/${runId}/cancel`, { reason });
  }
}

export const apiBaseUrl = (): string =>
  (import.meta.env.VITE_CLOUD_API_URL as string | undefined) ?? 'http://127.0.0.1:8090';
