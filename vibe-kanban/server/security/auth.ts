import {
  createHash,
  randomBytes,
  randomUUID,
  scryptSync,
  timingSafeEqual,
} from "node:crypto";
import type { NextFunction, Request, Response } from "express";
import { isLoopbackHost, type NetworkSecurityConfig } from "./config.ts";
import { recordAudit } from "./audit.ts";

export const SESSION_COOKIE = "vk_session";

function hashToken(token: string) {
  return createHash("sha256").update(token).digest("hex");
}

export function hashPassword(password: string) {
  if (password.length < 12)
    throw new Error("password must contain at least 12 characters");
  if (password.length > 1024)
    throw new Error("password must contain at most 1024 characters");
  const salt = randomBytes(16);
  const derived = scryptSync(password, salt, 32);
  return `scrypt$v1$${salt.toString("base64")}$${derived.toString("base64")}`;
}

export function verifyPassword(password: string, stored: string) {
  const [algorithm, version, saltValue, hashValue] = stored.split("$");
  if (algorithm !== "scrypt" || version !== "v1" || !saltValue || !hashValue)
    return false;
  const expected = Buffer.from(hashValue, "base64");
  const actual = scryptSync(
    password,
    Buffer.from(saltValue, "base64"),
    expected.length,
  );
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}

function cookies(header = "") {
  return Object.fromEntries(
    header
      .split(";")
      .map((part) => part.trim().split("="))
      .filter(([key, value]) => key && value)
      .map(([key, value]) => [key, decodeURIComponent(value)]),
  );
}

function requestToken(req: Request) {
  const authorization = req.headers.authorization;
  if (authorization?.startsWith("Bearer "))
    return { value: authorization.slice(7), kind: "bearer" as const };
  const value = cookies(req.headers.cookie)[SESSION_COOKIE];
  return value ? { value, kind: "cookie" as const } : null;
}

function isLoopbackRequest(req: Request) {
  const address = req.socket.remoteAddress || "";
  return isLoopbackHost(address.replace(/^::ffff:/, ""));
}

function originAllowed(req: Request, config: NetworkSecurityConfig) {
  const origin = req.headers.origin;
  if (!origin) return true;
  try {
    const parsed = new URL(origin);
    const requestHost = String(req.headers.host || "").toLowerCase();
    return (
      parsed.host.toLowerCase() === requestHost ||
      config.allowedOrigins.includes(origin)
    );
  } catch {
    return false;
  }
}

export function createAuthService(
  db: any,
  config: NetworkSecurityConfig,
  passwordHash: () => string,
) {
  const cleanup = () =>
    db
      .prepare(
        "DELETE FROM gateway_auth_sessions WHERE expires_at <= ? OR revoked_at IS NOT NULL",
      )
      .run(new Date().toISOString());
  const authenticateToken = (token: string) => {
    cleanup();
    const row = db
      .prepare(
        "SELECT * FROM gateway_auth_sessions WHERE token_hash = ? AND revoked_at IS NULL AND expires_at > ?",
      )
      .get(hashToken(token), new Date().toISOString()) as any;
    if (row)
      db.prepare(
        "UPDATE gateway_auth_sessions SET last_seen_at = ? WHERE id = ?",
      ).run(new Date().toISOString(), row.id);
    return row || null;
  };

  return {
    login(
      password: string,
      meta: { remoteAddress?: string; userAgent?: string },
    ) {
      if (!verifyPassword(password, passwordHash())) {
        recordAudit(db, {
          action: "auth.login",
          status: "failed",
          actor: "anonymous",
          remoteAddress: meta.remoteAddress,
        });
        return null;
      }
      const token = randomBytes(32).toString("base64url");
      const id = randomUUID();
      const createdAt = new Date();
      const expiresAt = new Date(
        createdAt.getTime() + config.sessionTtlHours * 60 * 60 * 1000,
      );
      db.prepare(
        "INSERT INTO gateway_auth_sessions(id, token_hash, created_at, expires_at, last_seen_at, remote_address, user_agent) VALUES (?, ?, ?, ?, ?, ?, ?)",
      ).run(
        id,
        hashToken(token),
        createdAt.toISOString(),
        expiresAt.toISOString(),
        createdAt.toISOString(),
        meta.remoteAddress || "",
        meta.userAgent || "",
      );
      recordAudit(db, {
        action: "auth.login",
        status: "succeeded",
        actor: id,
        remoteAddress: meta.remoteAddress,
      });
      return {
        id,
        token,
        createdAt: createdAt.toISOString(),
        expiresAt: expiresAt.toISOString(),
      };
    },
    authenticateRequest(req: Request) {
      if (!config.lanEnabled && isLoopbackRequest(req))
        return { id: "local", local: true, tokenKind: "local" as const };
      const token = requestToken(req);
      const session = token ? authenticateToken(token.value) : null;
      return session
        ? { ...session, local: false, tokenKind: token!.kind }
        : null;
    },
    authenticateSocket(headers: Record<string, string | string[] | undefined>) {
      if (!config.lanEnabled) return { id: "local", local: true };
      const cookieToken = cookies(
        typeof headers.cookie === "string" ? headers.cookie : "",
      )[SESSION_COOKIE];
      const authorization =
        typeof headers.authorization === "string" ? headers.authorization : "";
      const bearer = authorization.startsWith("Bearer ")
        ? authorization.slice(7)
        : "";
      return authenticateToken(cookieToken || bearer);
    },
    middleware(req: Request, res: Response, next: NextFunction) {
      const session = this.authenticateRequest(req);
      if (!session)
        return res.status(401).json({ error: "authentication required" });
      if (
        !["GET", "HEAD", "OPTIONS"].includes(req.method) &&
        session.tokenKind === "cookie" &&
        !originAllowed(req, config)
      ) {
        recordAudit(db, {
          action: "auth.origin",
          status: "blocked",
          actor: session.id,
          remoteAddress: req.ip,
          detail: { origin: req.headers.origin || "missing" },
        });
        return res.status(403).json({ error: "request origin is not allowed" });
      }
      res.locals.gatewaySession = session;
      next();
    },
    revoke(id: string) {
      const result = db
        .prepare(
          "UPDATE gateway_auth_sessions SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL",
        )
        .run(new Date().toISOString(), id);
      return { revoked: Boolean(result.changes), id };
    },
    revokeAll() {
      const result = db
        .prepare(
          "UPDATE gateway_auth_sessions SET revoked_at = ? WHERE revoked_at IS NULL",
        )
        .run(new Date().toISOString());
      return { revoked: Number(result.changes) };
    },
    sessions() {
      cleanup();
      return db
        .prepare(
          "SELECT id, created_at AS createdAt, expires_at AS expiresAt, last_seen_at AS lastSeenAt, remote_address AS remoteAddress, user_agent AS userAgent FROM gateway_auth_sessions WHERE revoked_at IS NULL ORDER BY last_seen_at DESC",
        )
        .all();
    },
    originAllowed,
  };
}

export function sessionCookie(
  token: string,
  maxAgeSeconds: number,
  secure = false,
) {
  return `${SESSION_COOKIE}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAgeSeconds}${secure ? "; Secure" : ""}`;
}

export function clearSessionCookie() {
  return `${SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0`;
}
