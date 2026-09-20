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

/**
 * The password is whatever the person choosing it wants it to be.
 *
 * There was a twelve-character minimum, which read as security and worked as an obstacle: it stood between
 * somebody and the thing they were actually trying to do — reach their own workspace from their own phone, on
 * their own wifi — for a threat model that does not hold there. The only person it inconvenienced was the one
 * setting it. Length is their judgement to make, not this function's.
 */
export function hashPassword(password: string) {
  if (!password.length) throw new Error("a password cannot be empty");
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

function originAllowed(
  req: Request,
  config: NetworkSecurityConfig,
  extra: string[] = [],
) {
  const origin = req.headers.origin;
  if (!origin) return true;
  try {
    const parsed = new URL(origin);
    const requestHost = String(req.headers.host || "").toLowerCase();
    return (
      parsed.host.toLowerCase() === requestHost ||
      config.allowedOrigins.includes(origin) ||
      // The workspace's own public address. A provider may or may not forward the original Host, so allowing it
      // by name is what keeps a shared workspace usable without loosening the check for anything else.
      extra.some((allowed) => allowed === parsed.origin)
    );
  } catch {
    return false;
  }
}

export type SessionMember = {
  id: string;
  displayName: string;
  role: "owner" | "editor" | "viewer";
  color: string;
};

export type MemberDirectory = {
  memberById: (db: any, id: string) => SessionMember | null;
  ownerMember: (db: any) => SessionMember;
  touchMember: (db: any, id: string) => void;
};

export function createAuthService(
  db: any,
  config: NetworkSecurityConfig,
  passwordHash: () => string,
  directory?: MemberDirectory,
  /**
   * Whether this workspace currently has a public address. A tunnel provider runs on this machine and forwards to
   * loopback, so once one is live every request arrives from 127.0.0.1 — including a stranger's. Loopback stops
   * meaning "the person sitting here" the moment the workspace is shared.
   */
  isShared: () => boolean = () => false,
  /** The workspace's own public address, which is always an origin it must accept from. */
  sharedOrigins: () => string[] = () => [],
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

  /**
   * Who a session belongs to. A session with no member is the owner: either someone sitting at the machine with LAN
   * mode off, or someone who signed in with the workspace password, which is the owner's password. A session whose
   * member has been revoked is no longer a session at all.
   */
  const resolveMember = (session: any) => {
    if (!session || !directory) return session;
    if (!session.member_id)
      return {
        ...session,
        member: directory.ownerMember(db),
        role: "owner" as const,
      };
    const member = directory.memberById(db, session.member_id);
    if (!member || (member as any).revokedAt) return null;
    directory.touchMember(db, member.id);
    return { ...session, member, role: member.role };
  };

  const issueSession = (
    memberId: string | null,
    meta: { remoteAddress?: string; userAgent?: string },
  ) => {
    const token = randomBytes(32).toString("base64url");
    const id = randomUUID();
    const createdAt = new Date();
    const expiresAt = new Date(
      createdAt.getTime() + config.sessionTtlHours * 60 * 60 * 1000,
    );
    db.prepare(
      "INSERT INTO gateway_auth_sessions(id, token_hash, created_at, expires_at, last_seen_at, remote_address, user_agent, member_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
    ).run(
      id,
      hashToken(token),
      createdAt.toISOString(),
      expiresAt.toISOString(),
      createdAt.toISOString(),
      meta.remoteAddress || "",
      meta.userAgent || "",
      memberId,
    );
    return {
      id,
      token,
      createdAt: createdAt.toISOString(),
      expiresAt: expiresAt.toISOString(),
    };
  };

  return {
    /** A session for someone who redeemed an invite. They never see the workspace password. */
    loginAsMember(
      memberId: string,
      meta: { remoteAddress?: string; userAgent?: string },
    ) {
      const session = issueSession(memberId, meta);
      recordAudit(db, {
        action: "auth.join",
        status: "succeeded",
        actor: memberId,
        remoteAddress: meta.remoteAddress,
      });
      return session;
    },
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
      // The workspace password is the owner's password, so it issues an owner session with no member of its own.
      const session = issueSession(null, meta);
      recordAudit(db, {
        action: "auth.login",
        status: "succeeded",
        actor: session.id,
        remoteAddress: meta.remoteAddress,
      });
      return session;
    },
    authenticateRequest(req: Request) {
      // Somebody who signed in is who they said they were, wherever they are sitting. Checking this first stops a
      // guest invited to one ticket from becoming the owner merely by opening the workspace on its own machine.
      const token = requestToken(req);
      const session = token ? authenticateToken(token.value) : null;
      const resolved = session ? resolveMember(session) : null;
      if (resolved)
        return { ...resolved, local: false, tokenKind: token!.kind };
      // Nobody signed in: on a workspace that is not reachable from anywhere else, that is the person at the machine.
      if (!config.lanEnabled && !isShared() && isLoopbackRequest(req))
        return {
          id: "local",
          local: true,
          tokenKind: "local" as const,
          role: "owner" as const,
          member: directory ? directory.ownerMember(db) : null,
        };
      return null;
    },
    authenticateSocket(headers: Record<string, string | string[] | undefined>) {
      const identified = resolveMember(
        authenticateToken(
          cookies(typeof headers.cookie === "string" ? headers.cookie : "")[
            SESSION_COOKIE
          ] || "",
        ),
      );
      if (identified) return identified;
      if (!config.lanEnabled && !isShared())
        return {
          id: "local",
          local: true,
          role: "owner" as const,
          member: directory ? directory.ownerMember(db) : null,
        };
      const cookieToken = cookies(
        typeof headers.cookie === "string" ? headers.cookie : "",
      )[SESSION_COOKIE];
      const authorization =
        typeof headers.authorization === "string" ? headers.authorization : "";
      const bearer = authorization.startsWith("Bearer ")
        ? authorization.slice(7)
        : "";
      return resolveMember(authenticateToken(cookieToken || bearer));
    },
    middleware(req: Request, res: Response, next: NextFunction) {
      const session = this.authenticateRequest(req);
      if (!session)
        return res.status(401).json({ error: "authentication required" });
      if (
        !["GET", "HEAD", "OPTIONS"].includes(req.method) &&
        session.tokenKind === "cookie" &&
        !originAllowed(req, config, sharedOrigins())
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
    originAllowed: (req: Request, config: NetworkSecurityConfig) =>
      originAllowed(req, config, sharedOrigins()),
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
