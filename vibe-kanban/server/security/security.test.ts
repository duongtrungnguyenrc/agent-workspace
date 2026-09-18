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
import { createCredentialVault } from "./vault.ts";
import {
  redactSensitiveValue,
  registerSensitiveValue,
} from "../gateway/security.ts";

function database() {
  const db = new DatabaseSync(":memory:");
  db.exec(`
    CREATE TABLE gateway_credentials (id TEXT PRIMARY KEY, label TEXT NOT NULL, ciphertext TEXT NOT NULL, nonce TEXT NOT NULL, auth_tag TEXT NOT NULL, algorithm TEXT NOT NULL, key_version INTEGER NOT NULL DEFAULT 1, secret_hint TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
    CREATE TABLE gateway_auth_sessions (id TEXT PRIMARY KEY, token_hash TEXT NOT NULL UNIQUE, created_at TEXT NOT NULL, expires_at TEXT NOT NULL, last_seen_at TEXT NOT NULL, revoked_at TEXT, remote_address TEXT NOT NULL DEFAULT '', user_agent TEXT NOT NULL DEFAULT '');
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
  const security = createSecurity({ db, setting, setSetting });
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
