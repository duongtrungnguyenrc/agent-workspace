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
import { readNetworkConfig } from "./config.ts";
import { createRateLimit } from "./rate-limit.ts";
import { createCredentialVault } from "./vault.ts";

type SecurityDependencies = {
  db: any;
  setting: (db: any, key: string, fallback?: string | null) => string | null;
  setSetting: (db: any, key: string, value: string) => void;
};

function remote(req: Request) {
  return req.ip || req.socket.remoteAddress || "";
}

export function createSecurity(deps: SecurityDependencies) {
  const { db, setting, setSetting } = deps;
  const config = readNetworkConfig(db, setting);
  const vault = createCredentialVault(db);
  const auth = createAuthService(db, config, () =>
    String(setting(db, "gateway_password_hash", "") || ""),
  );
  const publicRouter = Router();
  const protectedRouter = Router();
  const loginLimit = createRateLimit({ windowMs: 60_000, limit: 10 });
  const mutationLimit = createRateLimit({ windowMs: 60_000, limit: 120 });

  publicRouter.get("/security/status", (req, res) => {
    const session = auth.authenticateRequest(req);
    res.json({
      lanEnabled: config.lanEnabled,
      authenticationRequired: config.lanEnabled && !session,
      authenticated: Boolean(session),
    });
  });
  publicRouter.post("/security/login", loginLimit, (req, res) => {
    if (!config.lanEnabled)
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

  protectedRouter.use((req, res, next) => auth.middleware(req, res, next));
  protectedRouter.use((req, res, next) =>
    ["GET", "HEAD", "OPTIONS"].includes(req.method)
      ? next()
      : mutationLimit(req, res, next),
  );
  protectedRouter.get("/security/settings", (_req, res) => {
    const current = readNetworkConfig(db, setting);
    res.json({
      lanEnabled: current.lanEnabled,
      bindHost: current.bindHost,
      authConfigured: current.authConfigured,
      sessionTtlHours: current.sessionTtlHours,
      allowedOrigins: current.allowedOrigins,
      restartRequired: true,
      vault: vault.status(),
      credentials: vault.list(),
      sessions: auth.sessions(),
      audit: listAudit(db, 30),
    });
  });
  protectedRouter.post("/security/settings", (req, res) => {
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
      detail: { fields: Object.keys(body).filter((key) => key !== "password") },
    });
    res.json({ saved: true, restartRequired: true });
  });
  protectedRouter.post("/security/logout", (req, res) => {
    const id = res.locals.gatewaySession?.id;
    if (id && id !== "local") auth.revoke(id);
    res.setHeader("Set-Cookie", clearSessionCookie());
    res.json({ authenticated: false });
  });
  protectedRouter.post("/security/sessions/:id/revoke", (req, res) =>
    res.json(auth.revoke(req.params.id)),
  );

  protectedRouter.post("/credentials", (req, res) => {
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
  protectedRouter.post("/credentials/:id/test", (req, res) => {
    const result = vault.test(req.params.id);
    recordAudit(db, {
      action: "credential.test",
      status: result.ok ? "succeeded" : "failed",
      actor: res.locals.gatewaySession?.id,
      remoteAddress: remote(req),
      detail: { credentialId: req.params.id },
    });
    res.json(result);
  });
  protectedRouter.delete("/credentials/:id", (req, res) => {
    const result = vault.remove(req.params.id);
    recordAudit(db, {
      action: "credential.delete",
      status: "succeeded",
      actor: res.locals.gatewaySession?.id,
      remoteAddress: remote(req),
      detail: { credentialId: req.params.id },
    });
    res.json(result);
  });
  protectedRouter.post("/credentials/rotate", (req, res) => {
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
  });

  return {
    config,
    auth,
    vault,
    publicRouter,
    protectedRouter,
    protect: (req: Request, res: Response, next: NextFunction) =>
      auth.middleware(req, res, next),
  };
}
