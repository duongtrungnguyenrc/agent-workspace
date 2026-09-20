import {
  Router,
  type NextFunction,
  type Request,
  type Response,
} from "express";
import {
  clearSessionCookie,
  createAuthService,
  hashPassword,
  sessionCookie,
} from "./auth.ts";
import { listAudit, recordAudit } from "./audit.ts";
import {
  isLoopbackHost,
  readNetworkConfig,
  resolveServerHost,
} from "./config.ts";
import { logger } from "../logging.ts";
import { lanAddresses, lanUrl } from "../discovery/service.ts";
import { createRateLimit } from "./rate-limit.ts";
import { createCredentialVault } from "./vault.ts";

type SecurityDependencies = {
  db: any;
  setting: (db: any, key: string, fallback?: string | null) => string | null;
  setSetting: (db: any, key: string, value: string) => void;
  // The member and invite domain, which the CLI owns and the server borrows.
  memberById: (db: any, id: string) => any;
  ownerMember: (db: any) => any;
  touchMember: (db: any, id: string) => void;
  listMembers: (db: any, options?: { includeRevoked?: boolean }) => any[];
  renameMember: (db: any, args: any) => any;
  revokeMember: (db: any, args: any) => any;
  createInvite: (db: any, args: any) => any;
  listInvites: (db: any) => any[];
  revokeInvite: (db: any, args: any) => any;
  redeemInvite: (db: any, args: any) => any;
  /** The public address of this workspace, when one is live. Changes what loopback means — see createAuthService. */
  tunnel?: {
    status: () => { url: string | null; status: string };
  };
  /** The other workspaces on this network, and this one's own presence on it. */
  discovery?: any;
  /** Puts this workspace's beacon on the network, exactly as the server assembles it. */
  announce?: () => void;
  workspaceCode?: () => string;
  listCowork?: (db: any) => any[];
  setCoworkStatus?: (db: any, args: { id: string; status: string }) => any;
  acceptCowork?: (id: string) => Promise<any>;
  coworkSay?: (input: {
    id: string;
    kind?: string;
    author?: string;
    body: string;
  }) => Promise<any>;
  coworkAssign?: (input: {
    id: string;
    part: string;
    status?: string;
  }) => Promise<any>;
  coworkReport?: (input: { id: string; status: string }) => Promise<any>;
  dropCowork?: (db: any, args: { id: string }) => any;
  saveCoworkPart?: (db: any, args: Record<string, unknown>) => any;
  deleteCoworkPart?: (db: any, args: { id: string }) => any;
  coworkSyncPlan?: (id: string) => Promise<any>;
  /** Parks a run until the parts it named land, or until it is told they are not coming. */
  coworkPark?: (input: {
    ticketId: number;
    coworkId?: string | null;
    kind?: "part" | "reply" | "approval";
    waitingOn: string[];
    sessionId?: string | null;
    timeoutMs?: number;
  }) => { ready: boolean; wait: any };
  coworkWaitsOn?: (ticketId: number) => any[];
  coworkById?: (db: any, id: string) => any;
  listCoworkParts?: (db: any, args: { coworkId: string }) => any[];
  unmetDependencies?: (db: any, args: { coworkId: string; id: string }) => any[];
  bumpCoworkRevision?: (db: any, args: { id: string }) => any;
  approveCoworkPlan?: (db: any, args: { id: string; revision?: number }) => any;
  /** Puts a tunnel provider into the workspace's own bin, so nobody has to open a terminal for it. */
  installer?: any;
  /** Pairing with another workspace, and how this one refers to itself when it calls. */
  pairWithPeer?: (input: { url: string; token: string }) => Promise<any>;
  peerIdentity?: () => { name: string; url: string | null };
  /** Splits a join code into the workspace it names and the secret it carries. */
  parseJoinCode?: (value: string) => {
    code: string | null;
    url: string | null;
    token: string | null;
  };
  listPeers?: (db: any, args?: any) => any[];
  listPeerInvites?: (db: any) => any[];
  createPeerInvite?: (db: any, args: any) => any;
  revokePeerInvite?: (db: any, args: any) => any;
  revokePeer?: (db: any, args: any) => any;
  workspaceName?: () => string;
  /** The port this server bound, so a LAN address can be built without being told it twice. */
  listeningPort?: () => number;
  /** Moves the listener between loopback and the network, so the switch below means something immediately. */
  rebind?: (host: string) => Promise<{ host: string; moved: boolean }>;
};

function remote(req: Request) {
  return req.ip || req.socket.remoteAddress || "";
}

export function createSecurity(deps: SecurityDependencies) {
  const { db, setting, setSetting } = deps;
  const config = readNetworkConfig(db, setting);
  // Captured by the auth service, so it is refreshed in place rather than replaced.
  const refreshConfig = () =>
    Object.assign(config, readNetworkConfig(db, setting));
  const vault = createCredentialVault(db);
  const sharedUrl = () =>
    deps.tunnel?.status().status === "live" ? deps.tunnel.status().url : null;
  const auth = createAuthService(
    db,
    config,
    () => String(setting(db, "gateway_password_hash", "") || ""),
    {
      memberById: deps.memberById,
      ownerMember: deps.ownerMember,
      touchMember: deps.touchMember,
    },
    () => Boolean(sharedUrl()),
    () => {
      const url = sharedUrl();
      if (!url) return [];
      try {
        return [new URL(url).origin];
      } catch {
        return [];
      }
    },
  );
  /**
   * Roles are a ladder, not a set: an owner can do anything an editor can. Enforced here rather than only in the
   * interface, because a second browser tab is not a security boundary.
   */
  const RANK: Record<string, number> = { viewer: 1, editor: 2, owner: 3 };
  const requireRole =
    (minimum: "viewer" | "editor" | "owner") =>
    (req: Request, res: Response, next: NextFunction) => {
      const role = String(res.locals.gatewaySession?.role || "owner");
      if ((RANK[role] || 0) < RANK[minimum]) {
        recordAudit(db, {
          action: "auth.role",
          status: "blocked",
          actor:
            res.locals.gatewaySession?.member?.id ||
            res.locals.gatewaySession?.id,
          remoteAddress: remote(req),
          detail: { required: minimum, held: role, path: req.path },
        });
        return res
          .status(403)
          .json({ error: `this action needs the ${minimum} role` });
      }
      next();
    };
  const publicRouter = Router();
  const protectedRouter = Router();
  const loginLimit = createRateLimit({ windowMs: 60_000, limit: 10 });
  const mutationLimit = createRateLimit({ windowMs: 60_000, limit: 120 });
  // For the open co-work endpoint, which anybody on the network can reach.
  const knockLimit = createRateLimit({ windowMs: 60_000, limit: 20 });

  publicRouter.get("/security/status", (req, res) => {
    const session = auth.authenticateRequest(req);
    const shared = Boolean(sharedUrl());
    res.json({
      lanEnabled: config.lanEnabled,
      shared,
      authenticationRequired: (config.lanEnabled || shared) && !session,
      authenticated: Boolean(session),
    });
  });
  publicRouter.post("/security/login", loginLimit, (req, res) => {
    if (!config.lanEnabled && !sharedUrl())
      return res.json({ authenticated: true, local: true });
    if (!auth.originAllowed(req, config))
      return res.status(403).json({ error: "request origin is not allowed" });
    const session = auth.login(String(req.body?.password || ""), {
      remoteAddress: remote(req),
      userAgent: String(req.headers["user-agent"] || ""),
    });
    if (!session) return res.status(401).json({ error: "invalid password" });
    if (req.body?.mode === "bearer")
      return res.json({
        authenticated: true,
        token: session.token,
        expiresAt: session.expiresAt,
      });
    res.setHeader(
      "Set-Cookie",
      sessionCookie(
        session.token,
        config.sessionTtlHours * 60 * 60,
        req.secure,
      ),
    );
    res.json({ authenticated: true, expiresAt: session.expiresAt });
  });

  /**
   * Turning an invite link into a session. Public by necessity — the person holding the link has no session yet —
   * and rate-limited on the same limiter as the password, because a token is the only thing standing here.
   */
  publicRouter.post("/members/join", loginLimit, (req, res) => {
    if (!auth.originAllowed(req, config))
      return res.status(403).json({ error: "request origin is not allowed" });
    const member = deps.redeemInvite(db, {
      token: String(req.body?.token || ""),
      displayName: String(req.body?.displayName || ""),
    });
    const session = auth.loginAsMember(member.id, {
      remoteAddress: remote(req),
      userAgent: String(req.headers["user-agent"] || ""),
    });
    if (req.body?.mode === "bearer")
      return res.status(201).json({
        member,
        landing: member.landing || "/",
        token: session.token,
        expiresAt: session.expiresAt,
      });
    res.setHeader(
      "Set-Cookie",
      sessionCookie(
        session.token,
        config.sessionTtlHours * 60 * 60,
        req.secure,
      ),
    );
    res.status(201).json({
      member,
      landing: member.landing || "/",
      expiresAt: session.expiresAt,
    });
  });

  protectedRouter.use((req, res, next) => auth.middleware(req, res, next));
  protectedRouter.use((req, res, next) =>
    ["GET", "HEAD", "OPTIONS"].includes(req.method)
      ? next()
      : mutationLimit(req, res, next),
  );
  protectedRouter.get(
    "/security/settings",
    requireRole("owner"),
    (_req, res) => {
      const current = readNetworkConfig(db, setting);
      res.json({
        lanEnabled: current.lanEnabled,
        bindHost: current.bindHost,
        authConfigured: current.authConfigured,
        sessionTtlHours: current.sessionTtlHours,
        allowedOrigins: current.allowedOrigins,
        restartRequired: false,
        vault: vault.status(),
        credentials: vault.list(),
        sessions: auth.sessions(),
        audit: listAudit(db, 30),
      });
    },
  );
  protectedRouter.post(
    "/security/settings",
    requireRole("owner"),
    async (req, res) => {
      const body = req.body || {};
      const nextPasswordHash = body.password
        ? hashPassword(String(body.password))
        : "";
      const hasPassword = Boolean(
        nextPasswordHash || setting(db, "gateway_password_hash", ""),
      );
      if (body.lanEnabled && !hasPassword)
        throw new Error("configure a password before enabling LAN mode");
      const bindHost =
        body.bindHost === undefined ? null : String(body.bindHost).trim();
      if (bindHost !== null && !bindHost)
        throw new Error("bind host is required");
      let ttl: number | null = null;
      if (body.sessionTtlHours !== undefined) {
        ttl = Number(body.sessionTtlHours);
        if (!Number.isFinite(ttl) || ttl < 1 || ttl > 168)
          throw new Error("session TTL must be between 1 and 168 hours");
      }
      let origins: string[] | null = null;
      if (body.allowedOrigins !== undefined) {
        const nextOrigins: string[] = Array.isArray(body.allowedOrigins)
          ? body.allowedOrigins.map(String)
          : [];
        for (const origin of nextOrigins) {
          const protocol = new URL(origin).protocol;
          if (protocol !== "http:" && protocol !== "https:")
            throw new Error("allowed origins must use http or https");
        }
        origins = nextOrigins;
      }
      db.exec("BEGIN IMMEDIATE");
      try {
        if (nextPasswordHash)
          setSetting(db, "gateway_password_hash", nextPasswordHash);
        if (body.lanEnabled !== undefined)
          setSetting(
            db,
            "gateway_lan_enabled",
            body.lanEnabled ? "true" : "false",
          );
        if (bindHost !== null) setSetting(db, "gateway_bind_host", bindHost);
        if (ttl !== null)
          setSetting(db, "gateway_session_ttl_hours", String(ttl));
        if (origins !== null)
          setSetting(db, "gateway_allowed_origins", origins.join(","));
        if (nextPasswordHash) auth.revokeAll();
        db.exec("COMMIT");
      } catch (error) {
        try {
          db.exec("ROLLBACK");
        } catch {
          /* Preserve the original settings error. */
        }
        throw error;
      }
      recordAudit(db, {
        action: "security.settings",
        status: "updated",
        actor: res.locals.gatewaySession?.id,
        remoteAddress: remote(req),
        detail: {
          fields: Object.keys(body).filter((key) => key !== "password"),
        },
      });
      // What was just saved is what the boundary must use from here, including everywhere already holding it.
      const previousLan = config.lanEnabled;
      refreshConfig();
      const wanted = resolveServerHost(null, config);
      const moving = Boolean(deps.rebind) && body.lanEnabled !== undefined;

      // Moving the listener destroys every open connection, this request's included, so the answer goes out first
      // and the move happens once it has actually been written.
      res.json({
        saved: true,
        moving,
        host: wanted,
        lanUrl: config.lanEnabled ? lanUrl(deps.listeningPort?.() || 0) : null,
        restartRequired: !moving && body.lanEnabled !== undefined,
      });
      if (!moving) return;
      res.on("finish", () => {
        void deps.rebind!(wanted).catch((error: unknown) => {
          // Put the switch back rather than report a network address that nothing answers on.
          logger.warn("could not move the listener", {
            error: error instanceof Error ? error.message : String(error),
          });
          setSetting(db, "gateway_lan_enabled", previousLan ? "true" : "false");
          refreshConfig();
        });
      });
    },
  );
  protectedRouter.post("/security/logout", (req, res) => {
    const id = res.locals.gatewaySession?.id;
    if (id && id !== "local") auth.revoke(id);
    res.setHeader("Set-Cookie", clearSessionCookie());
    res.json({ authenticated: false });
  });
  protectedRouter.post("/security/sessions/:id/revoke", (req, res) =>
    res.json(auth.revoke(req.params.id)),
  );

  /**
   * Who you are and how you got here. Being connected from somewhere else is its own fact, separate from whether
   * anyone else is in the workspace: one person on a phone across the room is a remote session and not co-work.
   */
  protectedRouter.get("/members/me", (req, res) => {
    const address = String(req.ip || req.socket.remoteAddress || "").replace(
      /^::ffff:/,
      "",
    );
    const host = String(req.headers.host || "").toLowerCase();
    const shared = sharedUrl();
    let via: "local" | "lan" | "public" = "local";
    if (!isLoopbackHost(address) || (shared && host === new URL(shared).host)) {
      via = shared && host === new URL(shared).host ? "public" : "lan";
    }
    res.json({
      member: res.locals.gatewaySession?.member || null,
      role: res.locals.gatewaySession?.role || "owner",
      lanEnabled: config.lanEnabled,
      connection: { via, remote: via !== "local", host: host || null },
    });
  });
  protectedRouter.get("/members", (req, res) =>
    res.json(
      deps.listMembers(db, { includeRevoked: req.query.all === "true" }),
    ),
  );
  protectedRouter.post(
    "/members/:id/rename",
    requireRole("owner"),
    (req, res) =>
      res.json(
        deps.renameMember(db, {
          id: String(req.params.id),
          name: req.body?.name,
        }),
      ),
  );
  protectedRouter.post(
    "/members/:id/revoke",
    requireRole("owner"),
    (req, res) => {
      const result = deps.revokeMember(db, { id: String(req.params.id) });
      recordAudit(db, {
        action: "member.revoke",
        status: "succeeded",
        actor: res.locals.gatewaySession?.member?.id,
        remoteAddress: remote(req),
        detail: { memberId: String(req.params.id), sessions: result.sessions },
      });
      res.json(result);
    },
  );

  protectedRouter.get("/invites", requireRole("owner"), (_req, res) =>
    res.json(deps.listInvites(db)),
  );
  protectedRouter.post("/invites", requireRole("owner"), (req, res) => {
    const invite = deps.createInvite(db, req.body || {});
    recordAudit(db, {
      action: "invite.create",
      status: "succeeded",
      actor: res.locals.gatewaySession?.member?.id,
      remoteAddress: remote(req),
      // The token is deliberately not in the audit detail: it is a secret, and this is a log.
      detail: { inviteId: invite.id, role: invite.role, label: invite.label },
    });
    res.status(201).json(invite);
  });
  protectedRouter.post(
    "/invites/:id/revoke",
    requireRole("owner"),
    (req, res) => {
      const result = deps.revokeInvite(db, { id: String(req.params.id) });
      recordAudit(db, {
        action: "invite.revoke",
        status: "succeeded",
        actor: res.locals.gatewaySession?.member?.id,
        remoteAddress: remote(req),
        detail: { inviteId: String(req.params.id) },
      });
      res.json(result);
    },
  );

  /**
   * A public address for this workspace. Sharing is owner-only, and it needs a password first: the moment there is
   * an address, loopback stops meaning "the person sitting here", and everyone — including the owner — signs in.
   */
  const tunnelOr = (res: Response) => {
    if (deps.tunnel) return deps.tunnel as any;
    res.status(503).json({ error: "sharing is not available in this build" });
    return null;
  };
  protectedRouter.get("/tunnel", requireRole("owner"), (_req, res) => {
    const tunnel = tunnelOr(res);
    if (!tunnel) return;
    res.json({
      ...tunnel.status(),
      // What each provider needs, merged with what this workspace can fetch for it.
      providers: tunnel.providers().map((provider: any) => ({
        ...provider,
        ...(deps.installer
          ?.catalogue()
          .find((item: any) => item.id === provider.id) || {}),
      })),
      authConfigured: Boolean(setting(db, "gateway_password_hash", "")),
    });
  });
  protectedRouter.post(
    "/tunnel/start",
    requireRole("owner"),
    async (req, res, next) => {
      try {
        if (!setting(db, "gateway_password_hash", ""))
          throw new Error(
            "set a workspace password before sharing this workspace",
          );
        const provider = String(req.body?.provider || "cloudflared");
        const state =
          provider === "manual"
            ? (deps.tunnel as any).setManual(String(req.body?.url || ""))
            : await (deps.tunnel as any).start(
                provider,
                Number(req.body?.port) || 0,
              );
        recordAudit(db, {
          action: "tunnel.start",
          status: state.status === "live" ? "succeeded" : "failed",
          actor: res.locals.gatewaySession?.member?.id,
          remoteAddress: remote(req),
          // The address itself is public by design, so there is nothing to redact about it.
          detail: { provider, url: state.url, error: state.error },
        });
        res.json(state);
      } catch (error) {
        next(error);
      }
    },
  );
  /**
   * A provider is tens of megabytes, which over a slow link is minutes — far longer than a request should be held
   * open. So this starts the download and answers at once; how it is going arrives on the socket, and how it ended
   * is in the catalogue.
   */
  let installInFlight: string | null = null;
  protectedRouter.post("/tunnel/install", requireRole("owner"), (req, res) => {
    if (!deps.installer)
      return res
        .status(503)
        .json({ error: "installing is not available in this build" });
    if (installInFlight)
      return res
        .status(409)
        .json({ error: `${installInFlight} is already being installed` });
    // Only an id from the table: nothing here is a command or a URL a request can choose. Checked here rather than
    // inside the install, because answering "started" to something that was never going to start is a lie.
    const provider = String(req.body?.provider || "");
    const known = deps.installer
      .catalogue()
      .find((item: any) => item.id === provider);
    if (!known)
      return res.status(400).json({ error: `unknown provider: ${provider}` });
    if (!known.installable)
      return res.status(400).json({
        error: `${known.label} has to be installed on the system itself: ${known.manual}`,
      });
    const actor = res.locals.gatewaySession?.member?.id;
    const address = remote(req);
    installInFlight = provider;
    void deps.installer
      .install(provider)
      .then((result: any) =>
        recordAudit(db, {
          action: "tunnel.install",
          status: result.stage === "installed" ? "succeeded" : "failed",
          actor,
          remoteAddress: address,
          detail: { provider: result.provider, message: result.message },
        }),
      )
      .catch((error: unknown) => {
        const message = error instanceof Error ? error.message : String(error);
        recordAudit(db, {
          action: "tunnel.install",
          status: "failed",
          actor,
          remoteAddress: address,
          detail: { provider, message },
        });
        // Nothing is listening on the promise, so the interface hears about it the same way as everything else.
        deps.installer.report?.({ provider, stage: "failed", message });
      })
      .finally(() => {
        installInFlight = null;
      });
    res.status(202).json({ started: true, provider });
  });
  protectedRouter.post(
    "/tunnel/uninstall",
    requireRole("owner"),
    (req, res) => {
      if (!deps.installer)
        return res
          .status(503)
          .json({ error: "installing is not available in this build" });
      const result = deps.installer.remove(String(req.body?.provider || ""));
      recordAudit(db, {
        action: "tunnel.uninstall",
        status: "succeeded",
        actor: res.locals.gatewaySession?.member?.id,
        remoteAddress: remote(req),
        detail: { provider: String(req.body?.provider || ""), ...result },
      });
      res.json(result);
    },
  );
  protectedRouter.post("/tunnel/stop", requireRole("owner"), (req, res) => {
    const tunnel = tunnelOr(res);
    if (!tunnel) return;
    const state = tunnel.stop();
    recordAudit(db, {
      action: "tunnel.stop",
      status: "succeeded",
      actor: res.locals.gatewaySession?.member?.id,
      remoteAddress: remote(req),
    });
    res.json(state);
  });

  /**
   * Who else is on this network. Working together over a LAN needs no tunnel — everyone is already on the same
   * wire — so this is about knowing the address rather than getting one.
   */
  protectedRouter.get("/discovery", requireRole("owner"), (_req, res) => {
    const status = deps.discovery?.status() || {
      listening: false,
      advertising: null,
      peers: [],
    };
    res.json({
      ...status,
      name: deps.workspaceName?.() || "Vibe Kanban",
      // What to give somebody instead of an address: it survives this machine moving network or port.
      code: deps.workspaceCode?.() || "",
      lanEnabled: config.lanEnabled,
      lanUrl: lanUrl(deps.listeningPort?.() || 0),
      addresses: lanAddresses(),
      // What is actually happening, not merely what is stored: nothing is announced while the workspace is
      // listening on this machine alone, so the switch must not claim otherwise.
      enabled:
        config.lanEnabled &&
        setting(db, "discovery_enabled", "true") !== "false",
      // Whether opening it to the network will also need a password, which it does the first time.
      authConfigured: Boolean(setting(db, "gateway_password_hash", "")),
    });
  });
  protectedRouter.post("/discovery", requireRole("owner"), (req, res) => {
    if (req.body?.name !== undefined) {
      const name = String(req.body.name)
        .replace(/[\u0000-\u001f<>]/g, "")
        .trim()
        .slice(0, 60);
      if (!name) throw new Error("a workspace name is required");
      setSetting(db, "workspace_name", name);
    }
    if (req.body?.enabled !== undefined)
      setSetting(db, "discovery_enabled", req.body.enabled ? "true" : "false");
    const on =
      config.lanEnabled && setting(db, "discovery_enabled", "true") !== "false";
    const url = lanUrl(deps.listeningPort?.() || 0);
    // The server owns what goes into a beacon — the name, the address and the code — so ask it rather than
    // assembling a second, shorter version here that silently drops the code.
    deps.announce?.();
    res.json({
      ...(deps.discovery?.status() || {}),
      name: deps.workspaceName?.() || "Vibe Kanban",
      code: deps.workspaceCode?.() || "",
      lanEnabled: config.lanEnabled,
      lanUrl: url,
      enabled: on,
    });
  });

  /**
   * Invitations that arrived from other workspaces.
   *
   * An invitation is a code and a sentence about the work, nothing more: what it opens lives on the machine that
   * sent it, and it opens one ticket there. Only the owner of this workspace sees them, because deciding to go and
   * work on somebody else's ticket is not something a guest scoped to a single ticket here gets to do.
   */
  protectedRouter.get("/cowork", requireRole("owner"), (_req, res) =>
    res.json(
      (deps.listCowork?.(db) || []).filter(
        (entry: any) => entry.direction === "received",
      ),
    ),
  );

  /**
   * Taking up an invitation.
   *
   * Their workspace is asked what the work is, and a ticket for it is written **here** — this workspace's own
   * ticket, its own number, its own agent and branch. Nobody goes anywhere: two independent machines end up
   * holding the same piece of work, each entirely in its own terms. Where they are is asked of the network now,
   * because a code is a name and the address behind it is only true at the moment it is used.
   */
  protectedRouter.post(
    "/cowork/:id/accept",
    requireRole("owner"),
    async (req, res, next) => {
      try {
        if (!deps.acceptCowork)
          return res
            .status(503)
            .json({ error: "co-work is not available in this build" });
        res.status(201).json(await deps.acceptCowork(String(req.params.id)));
      } catch (error) {
        next(error);
      }
    },
  );

  /** Saying something into the shared conversation, which puts it in front of the other side too. */
  protectedRouter.post(
    "/cowork/:id/say",
    requireRole("editor"),
    async (req, res, next) => {
      try {
        if (!deps.coworkSay)
          return res
            .status(503)
            .json({ error: "co-work is not available in this build" });
        res.status(201).json(
          await deps.coworkSay({
            id: String(req.params.id),
            kind: req.body?.kind,
            author: res.locals.gatewaySession?.member?.displayName,
            body: String(req.body?.body || ""),
          }),
        );
      } catch (error) {
        next(error);
      }
    },
  );

  /** Handing over the part of the work this side decided is theirs. */
  protectedRouter.post(
    "/cowork/:id/part",
    requireRole("owner"),
    async (req, res, next) => {
      try {
        if (!deps.coworkAssign)
          return res
            .status(503)
            .json({ error: "co-work is not available in this build" });
        res.json(
          await deps.coworkAssign({
            id: String(req.params.id),
            part: String(req.body?.part || ""),
            status: req.body?.status,
          }),
        );
      } catch (error) {
        next(error);
      }
    },
  );

  /**
   * Letting go of a co-worker. One-sided: this side stops, and the other keeps its own record until it stops too.
   *
   * The ticket is untouched — it belongs to this workspace — and the point of the action is that a link which has
   * gone quiet for good can be cleared away, so the same workspace can be asked again from scratch.
   */
/**
 * Reporting progress is not amending the plan.
 *
 * Marking a part `doing` or moving it to 60% is the work happening, not a change to what was agreed — bumping
 * the revision for it would mean every approval died the moment anybody started.
 */
function isStatusOnly(body: any) {
  return (
    body?.title === undefined &&
    body?.ownerCode === undefined &&
    body?.dependsOn === undefined
  );
}

  /**
   * The shared plan: the work divided, item by item, each one belonging to one workspace.
   *
   * Editable by either side — whoever adds a part says whose it is — and pushed across as soon as it changes
   * rather than waiting for the next heartbeat, because the reason somebody is editing it is usually that
   * somebody else is waiting to know.
   */
  protectedRouter.post(
    "/cowork/:id/parts",
    requireRole("editor"),
    async (req, res, next) => {
      try {
        const id = String(req.params.id);
        const before = deps.coworkById!(db, id);
        // Merged onto the part as it stands, so saying only "this is done" is a sentence rather than a form:
        // the CLI already worked that way and the route did not, which made a status update demand a title.
        const current = req.body?.partId
          ? deps
              .listCoworkParts!(db, { coworkId: id })
              .find((part: any) => part.id === req.body.partId)
          : null;
        const part = deps.saveCoworkPart!(db, {
          ...(current || {}),
          id: req.body?.partId,
          coworkId: id,
          ownerCode: req.body?.ownerCode ?? current?.ownerCode,
          title: req.body?.title ?? current?.title,
          status: req.body?.status ?? current?.status,
          progress: req.body?.progress ?? current?.progress,
          // Dropped here once, so a plan full of dependencies arrived with none of them.
          dependsOn: req.body?.dependsOn ?? current?.dependsOn,
          updatedAt: new Date().toISOString(),
        });
        // Changing a published plan makes it a different plan. Approvals of the old one stop counting, and the
        // leader has to publish again — otherwise "everybody approved" quietly stops being about anything.
        if (before?.planRevision && !isStatusOnly(req.body))
          deps.bumpCoworkRevision!(db, { id });
        await deps.coworkSyncPlan?.(id).catch(() => undefined);
        res.status(201).json(part);
      } catch (error) {
        next(error);
      }
    },
  );

  protectedRouter.post(
    "/cowork/:id/parts/:partId/remove",
    requireRole("editor"),
    async (req, res, next) => {
      try {
        const id = String(req.params.id);
        const removed = deps.deleteCoworkPart!(db, {
          id: String(req.params.partId),
        });
        await deps.coworkSyncPlan?.(id).catch(() => undefined);
        res.json(removed);
      } catch (error) {
        next(error);
      }
    },
  );

  /**
   * Parking until the parts this one waits on have landed.
   *
   * With a session it parks the run — the agent stops costing anything and is woken when the work lands. Without
   * one it just writes the wait down and answers, which is what a terminal blocking on the same rows needs.
   */
  protectedRouter.post(
    "/cowork/:id/wait",
    requireRole("editor"),
    (req, res, next) => {
      try {
        const entry = deps.coworkById!(db, String(req.params.id));
        if (!entry) throw new Error("that co-work link is no longer here");
        const waitingOn = Array.isArray(req.body?.waitingOn)
          ? req.body.waitingOn.map((value: unknown) => String(value))
          : deps
              .unmetDependencies!(db, {
                coworkId: entry.id,
                id: String(req.body?.partId || ""),
              })
              .map((part: any) => part.id);
        res.status(201).json(
          deps.coworkPark!({
            ticketId: Number(entry.ticketId),
            coworkId: entry.id,
            kind: req.body?.kind,
            waitingOn,
            sessionId: req.body?.sessionId || null,
            timeoutMs: req.body?.timeoutMs,
          }),
        );
      } catch (error) {
        next(error);
      }
    },
  );

  /** Who is parked on what, so a stuck plan is visible rather than guessed at. */
  protectedRouter.get("/tickets/:id/cowork/waits", requireRole("editor"), (req, res) =>
    res.json(deps.coworkWaitsOn?.(Number(req.params.id)) || []),
  );

  /** Freezing the plan so it can be agreed to, and agreeing to it. */
  protectedRouter.post(
    "/cowork/:id/publish",
    requireRole("owner"),
    async (req, res, next) => {
      try {
        const entry = deps.bumpCoworkRevision!(db, { id: String(req.params.id) });
        await deps.coworkSyncPlan?.(entry.id).catch(() => undefined);
        res.json(entry);
      } catch (error) {
        next(error);
      }
    },
  );

  protectedRouter.post(
    "/cowork/:id/approve",
    requireRole("owner"),
    async (req, res, next) => {
      try {
        const entry = deps.approveCoworkPlan!(db, {
          id: String(req.params.id),
          revision: req.body?.revision,
        });
        await deps.coworkSyncPlan?.(entry.id).catch(() => undefined);
        res.json(entry);
      } catch (error) {
        next(error);
      }
    },
  );

  protectedRouter.post(
    "/cowork/:id/drop",
    requireRole("owner"),
    (req, res) => res.json(deps.dropCowork!(db, { id: String(req.params.id) })),
  );

  protectedRouter.post(
    "/cowork/:id/status",
    requireRole("editor"),
    async (req, res, next) => {
      try {
        const id = String(req.params.id);
        const status = String(req.body?.status || "");
        // Declining is this side's business alone and needs nobody told; everything else is news for them.
        res.json(
          status === "declined" || !deps.coworkReport
            ? deps.setCoworkStatus!(db, { id, status })
            : await deps.coworkReport({ id, status }),
        );
      } catch (error) {
        next(error);
      }
    },
  );

  /** Pairing with another workspace is the owner's decision, like every other way in or out. */
  protectedRouter.get("/peers", requireRole("owner"), (_req, res) =>
    res.json({
      peers: deps.listPeers?.(db) || [],
      invites: deps.listPeerInvites?.(db) || [],
      self: deps.peerIdentity?.() || null,
    }),
  );
  protectedRouter.post("/peers/invite", requireRole("owner"), (req, res) => {
    const invite = deps.createPeerInvite!(db, req.body || {});
    recordAudit(db, {
      action: "peer.invite",
      status: "succeeded",
      actor: res.locals.gatewaySession?.member?.id,
      remoteAddress: remote(req),
      detail: { inviteId: invite.id, label: invite.label },
    });
    res.status(201).json(invite);
  });
  protectedRouter.post(
    "/peers/invite/:id/revoke",
    requireRole("owner"),
    (req, res) =>
      res.json(deps.revokePeerInvite!(db, { id: String(req.params.id) })),
  );
  protectedRouter.post(
    "/peers/pair",
    requireRole("owner"),
    async (req, res, next) => {
      try {
        if (!deps.pairWithPeer)
          return res
            .status(503)
            .json({ error: "pairing is not available in this build" });
        // A code names a workspace; where it is answering is something this network can be asked.
        const parsed = deps.parseJoinCode?.(
          String(
            req.body?.code || `${req.body?.url || ""}#${req.body?.token || ""}`,
          ),
        );
        const url =
          parsed?.url ||
          (parsed?.code ? deps.discovery?.resolve(parsed.code) : null) ||
          req.body?.url;
        if (!url)
          throw new Error(
            parsed?.code
              ? `no workspace called ${parsed.code} is announcing itself on this network`
              : "a pairing needs a code or an address",
          );
        const peer = await deps.pairWithPeer({
          url,
          token: parsed?.token || req.body?.token,
        });
        recordAudit(db, {
          action: "peer.pair",
          status: "succeeded",
          actor: res.locals.gatewaySession?.member?.id,
          remoteAddress: remote(req),
          detail: { url: peer.url, name: peer.name },
        });
        res.status(201).json(peer);
      } catch (error) {
        next(error);
      }
    },
  );
  protectedRouter.post(
    "/peers/:id/revoke",
    requireRole("owner"),
    (req, res) => {
      const result = deps.revokePeer!(db, { id: String(req.params.id) });
      recordAudit(db, {
        action: "peer.revoke",
        status: "succeeded",
        actor: res.locals.gatewaySession?.member?.id,
        remoteAddress: remote(req),
        detail: result,
      });
      res.json(result);
    },
  );

  protectedRouter.post("/credentials", requireRole("owner"), (req, res) => {
    const credential = vault.upsert(req.body || {});
    recordAudit(db, {
      action: "credential.upsert",
      status: "succeeded",
      actor: res.locals.gatewaySession?.id,
      remoteAddress: remote(req),
      detail: { credentialId: credential.id, label: credential.label },
    });
    res.status(req.body?.id ? 200 : 201).json(credential);
  });
  protectedRouter.post(
    "/credentials/:id/test",
    requireRole("owner"),
    (req, res) => {
      const result = vault.test(String(req.params.id));
      recordAudit(db, {
        action: "credential.test",
        status: result.ok ? "succeeded" : "failed",
        actor: res.locals.gatewaySession?.id,
        remoteAddress: remote(req),
        detail: { credentialId: String(req.params.id) },
      });
      res.json(result);
    },
  );
  protectedRouter.delete(
    "/credentials/:id",
    requireRole("owner"),
    (req, res) => {
      const result = vault.remove(String(req.params.id));
      recordAudit(db, {
        action: "credential.delete",
        status: "succeeded",
        actor: res.locals.gatewaySession?.id,
        remoteAddress: remote(req),
        detail: { credentialId: String(req.params.id) },
      });
      res.json(result);
    },
  );
  protectedRouter.post(
    "/credentials/rotate",
    requireRole("owner"),
    (req, res) => {
      const result = vault.rotate();
      recordAudit(db, {
        action: "credential.rotate",
        status: "succeeded",
        actor: res.locals.gatewaySession?.id,
        remoteAddress: remote(req),
        detail: { credentialCount: result.credentialCount },
      });
      res.json({
        rotated: result.rotated,
        credentialCount: result.credentialCount,
      });
    },
  );

  return {
    config,
    knockLimit,
    refreshConfig,
    auth,
    vault,
    requireRole,
    publicRouter,
    protectedRouter,
    protect: (req: Request, res: Response, next: NextFunction) =>
      auth.middleware(req, res, next),
  };
}
