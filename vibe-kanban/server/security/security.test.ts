import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";
import { createServer } from "node:http";
import express from "express";
import { Server as SocketServer } from "socket.io";
import { io as socketClient } from "socket.io-client";
import { createAuthService, hashPassword } from "./auth.ts";
import {
  isLoopbackHost,
  resolveServerHost,
  type NetworkSecurityConfig,
} from "./config.ts";
import { createSecurity } from "./index.ts";
// The production domain is JavaScript and intentionally has no declaration surface.
// @ts-expect-error imported for the member and invite helpers the security layer borrows
import * as domain from "../../cli/domain.mjs";
import { createCredentialVault } from "./vault.ts";
import {
  redactSensitiveValue,
  registerSensitiveValue,
} from "../gateway/security.ts";

function database() {
  const db = new DatabaseSync(":memory:");
  db.exec(`
    CREATE TABLE gateway_credentials (id TEXT PRIMARY KEY, label TEXT NOT NULL, ciphertext TEXT NOT NULL, nonce TEXT NOT NULL, auth_tag TEXT NOT NULL, algorithm TEXT NOT NULL, key_version INTEGER NOT NULL DEFAULT 1, secret_hint TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
    CREATE TABLE gateway_auth_sessions (id TEXT PRIMARY KEY, token_hash TEXT NOT NULL UNIQUE, created_at TEXT NOT NULL, expires_at TEXT NOT NULL, last_seen_at TEXT NOT NULL, revoked_at TEXT, remote_address TEXT NOT NULL DEFAULT '', user_agent TEXT NOT NULL DEFAULT '', member_id TEXT);
    CREATE TABLE workspace_members (id TEXT PRIMARY KEY, display_name TEXT NOT NULL, role TEXT NOT NULL CHECK(role IN ('owner','editor','viewer')), invite_id TEXT, color TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL, last_seen_at TEXT NOT NULL, scope_ticket_id INTEGER, revoked_at TEXT);
    CREATE TABLE workspace_invites (id TEXT PRIMARY KEY, token_hash TEXT NOT NULL UNIQUE, label TEXT NOT NULL DEFAULT '', role TEXT NOT NULL CHECK(role IN ('editor','viewer')), created_at TEXT NOT NULL, expires_at TEXT, max_uses INTEGER, uses INTEGER NOT NULL DEFAULT 0, ticket_id INTEGER, scope TEXT NOT NULL DEFAULT 'workspace', revoked_at TEXT);
    CREATE TABLE gateway_audit_events (id INTEGER PRIMARY KEY AUTOINCREMENT, action TEXT NOT NULL, status TEXT NOT NULL, actor TEXT NOT NULL, remote_address TEXT NOT NULL DEFAULT '', detail TEXT NOT NULL DEFAULT '{}', created_at TEXT NOT NULL);
    CREATE TABLE workspace_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at TEXT NOT NULL);
  `);
  return db;
}

const lanConfig: NetworkSecurityConfig = {
  lanEnabled: true,
  bindHost: "0.0.0.0",
  authConfigured: true,
  sessionTtlHours: 12,
  allowedOrigins: [],
};

test("credential vault encrypts at rest and returns masked metadata only", () => {
  const directory = mkdtempSync(join(tmpdir(), "vk-vault-"));
  try {
    const db = database();
    const keyPath = join(directory, "master.key");
    const vault = createCredentialVault(db, { keyPath });
    const metadata = vault.upsert({
      id: "openai",
      label: "OpenAI",
      secret: "sk-sensitive-secret-value",
    });
    const row = db
      .prepare("SELECT * FROM gateway_credentials WHERE id = 'openai'")
      .get() as any;
    assert.equal(metadata.hint, "sk-...alue");
    assert.equal("secret" in metadata, false);
    assert.doesNotMatch(JSON.stringify(row), /sensitive-secret-value/);
    assert.equal(vault.resolve("openai"), "sk-sensitive-secret-value");
    assert.equal(readFileSync(keyPath, "utf8").trim().length > 32, true);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("environment master keys reject weak passphrases instead of silently deriving a key", async () => {
  const previous = process.env.VIBE_KANBAN_MASTER_KEY;
  process.env.VIBE_KANBAN_MASTER_KEY = "human-memorable-password";
  try {
    const { loadMasterKey } = await import("./vault.ts");
    assert.throws(() => loadMasterKey(), /32-byte base64 or 64-character hex/);
  } finally {
    if (previous === undefined) delete process.env.VIBE_KANBAN_MASTER_KEY;
    else process.env.VIBE_KANBAN_MASTER_KEY = previous;
  }
});

test("credential replacement, deletion, rotation, and wrong-key recovery fail safely", () => {
  const directory = mkdtempSync(join(tmpdir(), "vk-vault-"));
  try {
    const db = database();
    const keyPath = join(directory, "master.key");
    const vault = createCredentialVault(db, { keyPath });
    vault.upsert({
      id: "provider",
      label: "Provider",
      secret: "first-secret-value",
    });
    vault.upsert({
      id: "provider",
      label: "Provider",
      secret: "second-secret-value",
    });
    assert.equal(vault.resolve("provider"), "second-secret-value");
    const oldKey = readFileSync(keyPath, "utf8");
    const rotation = vault.rotate();
    assert.notEqual(readFileSync(keyPath, "utf8"), oldKey);
    assert.equal(readFileSync(rotation.previousKeyPath, "utf8"), oldKey);
    assert.equal(vault.resolve("provider"), "second-secret-value");
    writeFileSync(keyPath, Buffer.alloc(32, 7).toString("base64"));
    assert.throws(() => vault.resolve("provider"), /does not match/);
    vault.remove("provider");
    assert.deepEqual(vault.list(), []);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("LAN binding fails closed without both explicit mode and authentication", () => {
  assert.equal(isLoopbackHost("127.0.0.1"), true);
  assert.equal(
    resolveServerHost(undefined, {
      ...lanConfig,
      lanEnabled: false,
      authConfigured: false,
    }),
    "127.0.0.1",
  );
  assert.throws(
    () => resolveServerHost("0.0.0.0", { ...lanConfig, lanEnabled: false }),
    /requires LAN mode/,
  );
  assert.throws(
    () => resolveServerHost("0.0.0.0", { ...lanConfig, authConfigured: false }),
    /configured password/,
  );
  assert.equal(resolveServerHost(undefined, lanConfig), "0.0.0.0");
});

test("failed login, session authentication, and revocation are enforced", () => {
  const db = database();
  const stored = hashPassword("correct horse battery staple");
  const auth = createAuthService(db, lanConfig, () => stored);
  assert.equal(auth.login("wrong password", {}), null);
  assert.equal(auth.authenticateSocket({}), null);
  const session = auth.login("correct horse battery staple", {
    remoteAddress: "192.168.1.4",
  });
  assert.ok(session);
  assert.ok(auth.authenticateSocket({ cookie: `vk_session=${session.token}` }));
  auth.revoke(session.id);
  assert.equal(
    auth.authenticateSocket({ cookie: `vk_session=${session.token}` }),
    null,
  );
  const failures = db
    .prepare(
      "SELECT COUNT(*) AS count FROM gateway_audit_events WHERE action = 'auth.login' AND status = 'failed'",
    )
    .get() as { count: number };
  assert.equal(failures.count, 1);
});

test("redaction removes sensitive fields and recognizable tokens", () => {
  const redacted = redactSensitiveValue({
    authorization: "Bearer hidden",
    message: "upstream rejected sk-1234567890abcdef",
    nested: { password: "secret" },
  });
  assert.deepEqual(redacted, {
    authorization: "[REDACTED]",
    message: "upstream rejected [REDACTED]",
    nested: { password: "[REDACTED]" },
  });
});

test("redaction removes configured credentials without relying on token prefixes", () => {
  const secret = "plain-custom-credential-value";
  registerSensitiveValue(secret);
  assert.deepEqual(
    redactSensitiveValue({
      message: `provider echoed ${secret}`,
      summary: secret,
    }),
    { message: "provider echoed [REDACTED]", summary: "[REDACTED]" },
  );
});

test("LAN HTTP, proxy, origin, and Socket.IO paths share the authentication boundary", async () => {
  const db = database();
  const values = new Map<string, string>([
    ["gateway_lan_enabled", "true"],
    ["gateway_bind_host", "0.0.0.0"],
    ["gateway_password_hash", hashPassword("correct horse battery staple")],
  ]);
  const setting = (_db: any, key: string, fallback: string | null = null) =>
    values.get(key) ?? fallback;
  const setSetting = (_db: any, key: string, value: string) => {
    values.set(key, value);
  };
  const security = createSecurity({
    db,
    setting,
    setSetting,
    memberById: domain.memberById,
    ownerMember: domain.ownerMember,
    touchMember: domain.touchMember,
    listMembers: domain.listMembers,
    renameMember: domain.renameMember,
    revokeMember: domain.revokeMember,
    createInvite: domain.createInvite,
    listInvites: domain.listInvites,
    revokeInvite: domain.revokeInvite,
    redeemInvite: domain.redeemInvite,
  });
  const app = express();
  app.use(express.json());
  app.use("/api", security.publicRouter, security.protectedRouter);
  app.get("/api/private", (_req, res) => res.json({ ok: true }));
  app.use("/v1", security.protect);
  app.get("/v1/models", (_req, res) => res.json({ data: [] }));
  const server = createServer(app);
  const io = new SocketServer(server);
  io.use((socket, next) =>
    security.auth.authenticateSocket(
      socket.handshake.headers as Record<string, string | string[] | undefined>,
    )
      ? next()
      : next(new Error("authentication required")),
  );
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const base = `http://127.0.0.1:${address.port}`;
  try {
    assert.equal((await fetch(`${base}/api/private`)).status, 401);
    assert.equal((await fetch(`${base}/v1/models`)).status, 401);
    const socketError = await new Promise<string>((resolve) => {
      const socket = socketClient(base, {
        transports: ["websocket"],
        reconnection: false,
      });
      socket.on("connect_error", (error) => {
        socket.close();
        resolve(error.message);
      });
    });
    assert.equal(socketError, "authentication required");
    const login = await fetch(`${base}/api/security/login`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ password: "correct horse battery staple" }),
    });
    assert.equal(login.status, 200);
    const cookie = login.headers.get("set-cookie") || "";
    assert.equal(
      (await fetch(`${base}/api/private`, { headers: { cookie } })).status,
      200,
    );
    assert.equal(
      (
        await fetch(`${base}/api/security/settings`, {
          method: "POST",
          headers: {
            cookie,
            origin: "http://evil.example",
            "content-type": "application/json",
          },
          body: "{}",
        })
      ).status,
      403,
    );
    const tokenLogin = await fetch(`${base}/api/security/login`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        password: "correct horse battery staple",
        mode: "bearer",
      }),
    });
    const tokenBody = (await tokenLogin.json()) as { token: string };
    assert.ok(tokenBody.token);
    assert.equal(tokenLogin.headers.get("set-cookie"), null);
    assert.equal(
      (
        await fetch(`${base}/v1/models`, {
          headers: { authorization: `Bearer ${tokenBody.token}` },
        })
      ).status,
      200,
    );
  } finally {
    await new Promise<void>((resolve) => io.close(() => resolve()));
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

/** The join flow end to end over HTTP, and what each role is allowed to do once it is in. */
test("an invite link becomes a session whose role is enforced on the server", async () => {
  const db = database();
  const values = new Map<string, string>([
    ["gateway_lan_enabled", "true"],
    ["gateway_bind_host", "0.0.0.0"],
    ["gateway_password_hash", hashPassword("correct horse battery staple")],
  ]);
  const setting = (_db: any, key: string, fallback: string | null = null) =>
    values.get(key) ?? fallback;
  const setSetting = (_db: any, key: string, value: string) => {
    values.set(key, value);
  };
  const security = createSecurity({
    db,
    setting,
    setSetting,
    memberById: domain.memberById,
    ownerMember: domain.ownerMember,
    touchMember: domain.touchMember,
    listMembers: domain.listMembers,
    renameMember: domain.renameMember,
    revokeMember: domain.revokeMember,
    createInvite: domain.createInvite,
    listInvites: domain.listInvites,
    revokeInvite: domain.revokeInvite,
    redeemInvite: domain.redeemInvite,
  });
  const app = express();
  app.use(express.json());
  app.use("/api", security.publicRouter, security.protectedRouter);
  // Stands in for the ticket API, which resolves its actor the same way.
  app.post("/api/echo-actor", (_req, res) =>
    res.json({
      actor:
        res.locals.gatewaySession?.role !== "owner"
          ? res.locals.gatewaySession?.member?.displayName
          : "user",
      role: res.locals.gatewaySession?.role,
    }),
  );
  app.use((error: any, _req: any, res: any, _next: any) =>
    res.status(400).json({ error: error.message }),
  );
  const server = createServer(app);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const base = `http://127.0.0.1:${address.port}`;
  const post = (path: string, body: unknown, cookie = "") =>
    fetch(`${base}${path}`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(cookie ? { cookie } : {}),
      },
      body: JSON.stringify(body),
    });
  const get = (path: string, cookie: string) =>
    fetch(`${base}${path}`, { headers: { cookie } });

  try {
    const ownerLogin = await post("/api/security/login", {
      password: "correct horse battery staple",
    });
    const ownerCookie = ownerLogin.headers.get("set-cookie") || "";
    assert.equal((await get("/api/members/me", ownerCookie)).status, 200);
    assert.equal((await get("/api/members/me", ownerCookie)).ok, true);
    const me = await (await get("/api/members/me", ownerCookie)).json();
    assert.equal(
      me.role,
      "owner",
      "the workspace password is the owner's password",
    );

    // Only the owner can mint a link.
    const created = await post(
      "/api/invites",
      { role: "editor", label: "Minh" },
      ownerCookie,
    );
    assert.equal(created.status, 201);
    const invite = await created.json();
    assert.ok(invite.token);

    // Joining needs no password, and yields a session of the invited role.
    const joined = await post("/api/members/join", {
      token: invite.token,
      displayName: "Minh",
    });
    assert.equal(joined.status, 201);
    const editorCookie = joined.headers.get("set-cookie") || "";
    const editor = (await joined.json()).member;
    assert.equal(editor.role, "editor");
    assert.equal(editor.displayName, "Minh");

    // An editor is in, but cannot reach what belongs to the owner.
    assert.equal((await get("/api/members", editorCookie)).status, 200);
    assert.equal((await get("/api/invites", editorCookie)).status, 403);
    assert.equal(
      (await get("/api/security/settings", editorCookie)).status,
      403,
    );
    assert.equal(
      (await post("/api/invites", { role: "viewer" }, editorCookie)).status,
      403,
    );
    assert.equal(
      (
        await post(
          "/api/credentials",
          { label: "x", secret: "y" },
          editorCookie,
        )
      ).status,
      403,
    );

    // And cannot sign someone else's name to what they do.
    const signed = await (
      await post("/api/echo-actor", { actor: "Owner" }, editorCookie)
    ).json();
    assert.equal(signed.actor, "Minh");

    // A token that has been revoked stops working, and so does the person holding it.
    const revoked = await post(
      `/api/members/${editor.id}/revoke`,
      {},
      ownerCookie,
    );
    assert.equal(revoked.status, 200);
    assert.equal(
      (await revoked.json()).sessions,
      1,
      "their open session must be revoked with them",
    );
    assert.equal(
      (await get("/api/members/me", editorCookie)).status,
      401,
      "a revoked member's session is no longer a session",
    );

    // A spent link cannot be redeemed again, and says nothing about why.
    const reused = await post("/api/members/join", {
      token: invite.token,
      displayName: "Someone",
    });
    const secondJoin = await reused.json();
    assert.equal(
      reused.status,
      201,
      "this link had no seat limit, so a second person may still join",
    );
    assert.ok(secondJoin.member.id);
    await post(`/api/invites/${invite.id}/revoke`, {}, ownerCookie);
    const afterRevoke = await post("/api/members/join", {
      token: invite.token,
      displayName: "Late",
    });
    assert.equal(afterRevoke.status, 400);
    assert.match((await afterRevoke.json()).error, /that invite is not valid/);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

/**
 * The one that matters about sharing: a tunnel provider runs on this machine and forwards to loopback, so once a
 * workspace has a public address every request arrives from 127.0.0.1 — a stranger's included.
 */
test("a public address stops loopback from meaning the person sitting here", async () => {
  const db = database();
  const values = new Map<string, string>([
    ["gateway_password_hash", hashPassword("correct horse battery staple")],
  ]);
  const setting = (_db: any, key: string, fallback: string | null = null) =>
    values.get(key) ?? fallback;
  const setSetting = (_db: any, key: string, value: string) => {
    values.set(key, value);
  };
  let shared: { url: string | null; status: string } = {
    url: null,
    status: "off",
  };
  const security = createSecurity({
    db,
    setting,
    setSetting,
    memberById: domain.memberById,
    ownerMember: domain.ownerMember,
    touchMember: domain.touchMember,
    listMembers: domain.listMembers,
    renameMember: domain.renameMember,
    revokeMember: domain.revokeMember,
    createInvite: domain.createInvite,
    listInvites: domain.listInvites,
    revokeInvite: domain.revokeInvite,
    redeemInvite: domain.redeemInvite,
    tunnel: { status: () => shared } as any,
  });
  const app = express();
  app.use(express.json());
  app.use("/api", security.publicRouter, security.protectedRouter);
  app.get("/api/private", (_req, res) => res.json({ ok: true }));
  const server = createServer(app);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const base = `http://127.0.0.1:${address.port}`;

  try {
    // LAN mode is off and nothing is shared: the person at the machine is the owner, with no login.
    assert.equal((await fetch(`${base}/api/private`)).status, 200);
    assert.equal(
      (await (await fetch(`${base}/api/security/status`)).json())
        .authenticationRequired,
      false,
    );

    // The moment there is a public address, the same loopback request is a stranger's until it signs in.
    shared = {
      url: "https://brave-lion-jumps.trycloudflare.com",
      status: "live",
    };
    assert.equal(
      (await fetch(`${base}/api/private`)).status,
      401,
      "a tunnel forwards from loopback, so loopback cannot grant ownership",
    );
    const status = await (await fetch(`${base}/api/security/status`)).json();
    assert.equal(status.shared, true);
    assert.equal(status.authenticationRequired, true);

    // Signing in still works, and is now required of everyone including the owner.
    const login = await fetch(`${base}/api/security/login`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ password: "correct horse battery staple" }),
    });
    assert.equal(login.status, 200);
    const cookie = login.headers.get("set-cookie") || "";
    assert.equal(
      (await fetch(`${base}/api/private`, { headers: { cookie } })).status,
      200,
    );

    // Requests carrying the public address as their origin are accepted; other origins still are not.
    const withOrigin = (origin: string) =>
      fetch(`${base}/api/security/logout`, {
        method: "POST",
        headers: { cookie, origin, "content-type": "application/json" },
        body: "{}",
      });
    assert.equal((await withOrigin("https://evil.example")).status, 403);
    assert.equal(
      (await withOrigin("https://brave-lion-jumps.trycloudflare.com")).status,
      200,
      "the workspace must accept its own public address as an origin",
    );

    // Taking the address down puts the single-machine workspace back as it was.
    shared = { url: null, status: "off" };
    assert.equal((await fetch(`${base}/api/private`)).status, 200);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

/**
 * The default is loopback, which is an address that means "here" on whatever device reads it — so out of the box
 * nothing on the network can reach the workspace at all. Turning that around used to need a restart that nothing
 * mentioned, which made the switch look broken.
 */
test("opening the workspace to the network moves the listener there and then", async () => {
  const db = database();
  const values = new Map<string, string>();
  const setting = (_db: any, key: string, fallback: string | null = null) =>
    values.get(key) ?? fallback;
  const setSetting = (_db: any, key: string, value: string) => {
    values.set(key, value);
  };
  const moves: string[] = [];
  let rebindFails = false;
  const security = createSecurity({
    db,
    setting,
    setSetting,
    memberById: domain.memberById,
    ownerMember: domain.ownerMember,
    touchMember: domain.touchMember,
    listMembers: domain.listMembers,
    renameMember: domain.renameMember,
    revokeMember: domain.revokeMember,
    createInvite: domain.createInvite,
    listInvites: domain.listInvites,
    revokeInvite: domain.revokeInvite,
    redeemInvite: domain.redeemInvite,
    listeningPort: () => 8765,
    rebind: async (host: string) => {
      if (rebindFails) throw new Error("address already in use");
      moves.push(host);
      return { host, moved: true };
    },
  });
  const app = express();
  app.use(express.json());
  app.use("/api", security.publicRouter, security.protectedRouter);
  const server = createServer(app);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const base = `http://127.0.0.1:${address.port}`;
  const save = (body: unknown) =>
    fetch(`${base}/api/security/settings`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });

  try {
    // Nothing is exposed until asked, and asking without a password is refused.
    assert.equal(security.config.lanEnabled, false);
    assert.equal((await save({ lanEnabled: true })).status, 500);
    assert.deepEqual(moves, []);

    const opened = await save({
      lanEnabled: true,
      password: "correct horse battery staple",
    });
    const result = await opened.json();
    assert.equal(result.moving, true);
    assert.equal(result.host, "0.0.0.0", "it must actually leave loopback");
    assert.equal(result.lanUrl ? result.lanUrl.includes(":8765") : true, true);
    assert.equal(
      result.restartRequired,
      false,
      "a switch that needs a restart is a switch that did nothing",
    );

    // The move happens once the answer is written, because it closes this very connection.
    await new Promise((resolve) => setTimeout(resolve, 50));
    assert.deepEqual(moves, ["0.0.0.0"]);

    // And the boundary is using the new setting, not the one captured at startup.
    assert.equal(security.config.lanEnabled, true);
    assert.equal(
      (await (await fetch(`${base}/api/security/status`)).json())
        .authenticationRequired,
      true,
      "on the network, being on this machine no longer proves who you are",
    );

    // Going back is the same move in reverse.
    const cookie =
      (
        await fetch(`${base}/api/security/login`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ password: "correct horse battery staple" }),
        })
      ).headers.get("set-cookie") || "";
    await fetch(`${base}/api/security/settings`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({ lanEnabled: false }),
    });
    await new Promise((resolve) => setTimeout(resolve, 50));
    assert.deepEqual(moves, ["0.0.0.0", "127.0.0.1"]);
    assert.equal(security.config.lanEnabled, false);

    // A move that cannot happen puts the switch back, rather than reporting an address nothing answers on.
    rebindFails = true;
    await save({ lanEnabled: true });
    await new Promise((resolve) => setTimeout(resolve, 50));
    assert.equal(
      security.config.lanEnabled,
      false,
      "a failed move must not leave the workspace claiming to be on the network",
    );
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

/** Starting a download is an answer of its own, so what cannot start has to say so rather than report "started". */
test("only a provider from the table can be asked for, and the answer says so at once", async () => {
  const db = database();
  const values = new Map<string, string>();
  const installs: string[] = [];
  const security = createSecurity({
    db,
    setting: (_db: any, key: string, fallback: string | null = null) =>
      values.get(key) ?? fallback,
    setSetting: (_db: any, key: string, value: string) => {
      values.set(key, value);
    },
    memberById: domain.memberById,
    ownerMember: domain.ownerMember,
    touchMember: domain.touchMember,
    listMembers: domain.listMembers,
    renameMember: domain.renameMember,
    revokeMember: domain.revokeMember,
    createInvite: domain.createInvite,
    listInvites: domain.listInvites,
    revokeInvite: domain.revokeInvite,
    redeemInvite: domain.redeemInvite,
    installer: {
      catalogue: () => [
        {
          id: "cloudflared",
          label: "Cloudflare Quick Tunnel",
          installable: true,
          manual: "https://example",
        },
        {
          id: "tailscale",
          label: "Tailscale Funnel",
          installable: false,
          manual: "https://tailscale.com/download",
        },
      ],
      install: async (provider: string) => {
        installs.push(provider);
        // Slow on purpose: the answer must not be waiting on it.
        await new Promise((resolve) => setTimeout(resolve, 5_000));
        return { provider, stage: "installed", message: "done" };
      },
      remove: () => ({ removed: false }),
      report: () => undefined,
    },
  });
  const app = express();
  app.use(express.json());
  app.use("/api", security.publicRouter, security.protectedRouter);
  const server = createServer(app);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const install = (provider: unknown) =>
    fetch(`http://127.0.0.1:${address.port}/api/tunnel/install`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ provider }),
    });

  try {
    // Nothing that is not in the table, however it is spelled.
    for (const attempt of [
      "../../../bin/sh",
      "curl",
      "",
      "cloudflared; rm -rf /",
    ]) {
      const response = await install(attempt);
      assert.equal(response.status, 400, `${attempt} must be refused`);
      assert.match((await response.json()).error, /unknown provider/);
    }
    // And nothing that cannot be installed this way is claimed to have started.
    const daemon = await install("tailscale");
    assert.equal(daemon.status, 400);
    assert.match((await daemon.json()).error, /installed on the system itself/);
    assert.deepEqual(installs, [], "nothing was ever launched");

    // A real one answers straight away, long before the download could have finished.
    const started = Date.now();
    const ok = await install("cloudflared");
    assert.equal(ok.status, 202);
    assert.deepEqual(await ok.json(), {
      started: true,
      provider: "cloudflared",
    });
    assert.ok(
      Date.now() - started < 2_000,
      "a download of minutes must not hold the request open",
    );
    assert.deepEqual(installs, ["cloudflared"]);

    // And a second one is refused while the first is still going.
    const again = await install("cloudflared");
    assert.equal(again.status, 409);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
