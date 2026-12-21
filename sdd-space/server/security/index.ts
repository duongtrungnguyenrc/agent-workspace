import { Router, type Request } from "express";
import { createAuthService, sessionCookie } from "./auth.ts";
import { readNetworkConfig } from "./config.ts";
import { createRateLimit } from "./rate-limit.ts";

type SecurityDependencies = {
  db: any;
  setting: (db: any, key: string, fallback?: string | null) => string | null;
};

function remote(req: Request) {
  return req.ip || req.socket.remoteAddress || "";
}

export function createSecurity(deps: SecurityDependencies) {
  const { db, setting } = deps;
  const config = readNetworkConfig(db, setting);
  const auth = createAuthService(db, config, () => String(setting(db, "workspace_password_hash", "") || ""));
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
    if (!config.lanEnabled) return res.json({ authenticated: true, local: true });
    if (!auth.originAllowed(req, config)) return res.status(403).json({ error: "request origin is not allowed" });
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
    res.setHeader("Set-Cookie", sessionCookie(session.token, config.sessionTtlHours * 60 * 60, req.secure));
    res.json({ authenticated: true, expiresAt: session.expiresAt });
  });

  protectedRouter.use((req, res, next) => auth.middleware(req, res, next));
  protectedRouter.use((req, res, next) =>
    ["GET", "HEAD", "OPTIONS"].includes(req.method) ? next() : mutationLimit(req, res, next),
  );

  return {
    config,
    auth,
    publicRouter,
    protectedRouter,
  };
}
