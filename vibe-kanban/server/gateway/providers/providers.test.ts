import assert from "node:assert/strict";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";
import { createProviderRegistry } from "./service.ts";
import { createProviderRepository } from "./repository.ts";
import { probeAccount } from "./health.ts";
import {
  validateCapabilities,
  validatePricing,
  validateProviderInput,
} from "./validation.ts";

function database() {
  const db = new DatabaseSync(":memory:");
  db.exec(`
    PRAGMA foreign_keys = ON;
    CREATE TABLE gateway_credentials (id TEXT PRIMARY KEY);
    CREATE TABLE gateway_providers (id TEXT PRIMARY KEY, name TEXT NOT NULL, protocol TEXT NOT NULL, base_url TEXT NOT NULL, credential_id TEXT REFERENCES gateway_credentials(id) ON DELETE SET NULL, timeout_ms INTEGER NOT NULL DEFAULT 30000, runtime_env TEXT NOT NULL DEFAULT '{}', enabled INTEGER NOT NULL DEFAULT 1, health_status TEXT NOT NULL DEFAULT 'unknown', health_checked_at TEXT, health_latency_ms INTEGER, health_error TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
    CREATE TABLE gateway_models (id TEXT PRIMARY KEY, provider_id TEXT NOT NULL REFERENCES gateway_providers(id) ON DELETE CASCADE, upstream_id TEXT NOT NULL, display_name TEXT NOT NULL, capabilities TEXT NOT NULL, pricing TEXT, enabled INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, UNIQUE(provider_id, upstream_id));
    CREATE TABLE gateway_routes (id TEXT PRIMARY KEY, name TEXT NOT NULL, model_id TEXT NOT NULL REFERENCES gateway_models(id) ON DELETE CASCADE, description TEXT NOT NULL DEFAULT '', enabled INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
  `);
  return db;
}

function vault(secret = "sk-provider-secret-123456") {
  const held: Record<string, string> = {
    "provider-key": secret,
    // An extra variable's value is a credential like any other, whatever the variable is called.
    "router-profile": "team",
  };
  const labels: Record<string, string> = {
    "provider-key": "Provider key",
    "router-profile": "Router profile",
  };
  return {
    list: () =>
      Object.keys(held).map((id) => ({
        id,
        label: labels[id] || id,
        present: true,
        version: 1,
        hint: "sk-...3456",
        createdAt: "2026-01-01",
        updatedAt: "2026-01-01",
      })),
    resolve: (id: string) => {
      if (!(id in held)) throw new Error("credential not found");
      return held[id];
    },
    upsert: (input: { id?: string; label?: string; secret?: string }) => {
      const id = input.id || `sealed-${Object.keys(held).length}`;
      held[id] = String(input.secret || "");
      return { id, label: input.label || id };
    },
    withCredential: async (_id: string, action: (value: string) => unknown) =>
      action(secret),
  };
}

const capabilities = {
  contextWindow: 128_000,
  maxOutputTokens: 16_384,
  streaming: true,
  tools: true,
  vision: true,
  reasoning: true,
};
const pricing = {
  currency: "USD",
  inputPerMillion: 2.5,
  outputPerMillion: 10,
  cachedInputPerMillion: 0.25,
};

function seedRegistry(fetcher?: typeof fetch) {
  const db = database();
  for (const id of ["provider-key", "router-profile"])
    db.prepare("INSERT INTO gateway_credentials(id) VALUES (?)").run(id);
  const registry = createProviderRegistry(db, vault(), { fetcher });
  registry.saveProvider({
    id: "openai",
    name: "OpenAI",
    protocol: "openai-compatible",
    baseUrl: "https://api.example.test/v1/",
    credentialId: "provider-key",
    timeoutMs: 5_000,
    enabled: true,
  });
  registry.saveModel({
    id: "gpt-coding",
    providerId: "openai",
    upstreamId: "gpt-coding-1",
    displayName: "GPT Coding",
    capabilities,
    pricing,
    enabled: true,
  });
  registry.saveRoute({
    id: "fast",
    name: "Fast coding",
    modelId: "gpt-coding",
    description: "Low latency route",
    enabled: true,
  });
  return { db, registry };
}

test("registry CRUD retains capability and pricing metadata without exposing credential ids", () => {
  const { registry } = seedRegistry();
  const value = registry.list();
  assert.equal(value.providers.length, 1);
  assert.equal(value.providers[0].credentialId, undefined);
  assert.equal(value.providers[0].credentialRef.label, "Provider key");
  assert.equal(value.models[0].capabilities.contextWindow, 128_000);
  assert.equal(value.models[0].pricing.outputPerMillion, 10);
  assert.equal(JSON.stringify(value).includes("sk-provider-secret"), false);
  registry.saveProvider({ enabled: false }, "openai");
  assert.equal(registry.provider("openai").enabled, false);
});

test("route aliases resolve enabled model/provider pairs and reject disabled targets", () => {
  const { registry } = seedRegistry();
  const resolved = registry.resolve("fast");
  assert.equal(resolved.model.id, "gpt-coding");
  assert.equal(resolved.provider.id, "openai");
  registry.saveModel({ enabled: false }, "gpt-coding");
  assert.throws(() => registry.resolve("fast"), /disabled/);
});

test("provider deletion cascades models and aliases", () => {
  const { db, registry } = seedRegistry();
  registry.deleteProvider("openai");
  const repository = createProviderRepository(db);
  assert.deepEqual(repository.listProviders(), []);
  assert.deepEqual(repository.listModels(), []);
  assert.deepEqual(repository.listRoutes(), []);
});

test("a provider can use the sign-in this machine already has instead of a key", async () => {
  const { registry } = seedRegistry();
  registry.saveProvider({
    id: "claude-account", name: "Claude account", protocol: "anthropic-compatible",
    baseUrl: "https://api.anthropic.com", timeoutMs: 5_000, enabled: true,
    runtimeEnv: { auth: "account" },
  });
  registry.saveModel({ id: "account-sonnet", providerId: "claude-account", upstreamId: "claude-sonnet-4-5", displayName: "Sonnet", capabilities, enabled: true });
  assert.equal(registry.provider("claude-account").runtimeEnv.auth, "account");

  // Nothing is injected: the runtime already knows who it is, and no credential is asked for.
  const seen = await registry.withRuntimeConfig("account-sonnet", "claude-code", (config: any) => config);
  assert.deepEqual(seen.environment, {});
  assert.equal(seen.provider.authVar, "", "no variable is named, because no secret is handed over");

  // Only an Anthropic-compatible provider has such a sign-in to borrow.
  assert.throws(
    () => registry.saveProvider({ id: "openai-account", name: "Bad", protocol: "openai-compatible", baseUrl: "https://api.openai.com/v1", timeoutMs: 5_000, runtimeEnv: { auth: "account" } }),
    /sign-in this machine already has/,
  );
});

test("an account provider is healthy when the runtime is signed in, and says what to do when it is not", () => {
  const signedIn = probeAccount({}, (() => ({ status: 0, stdout: JSON.stringify({ loggedIn: true, email: "someone@example.test", authMethod: "claude.ai" }) })) as any);
  assert.equal(signedIn.status, "healthy");
  assert.equal(signedIn.account, "someone@example.test");

  const signedOut = probeAccount({}, (() => ({ status: 0, stdout: JSON.stringify({ loggedIn: false }) })) as any);
  assert.equal(signedOut.status, "unavailable");
  assert.match(signedOut.error, /claude auth login/);

  const missing = probeAccount({}, (() => ({ status: 127, error: new Error("not found") })) as any);
  assert.equal(missing.status, "unavailable");
  assert.match(missing.error, /not installed/);

  const noise = probeAccount({}, (() => ({ status: 0, stdout: "not json" })) as any);
  assert.equal(noise.status, "degraded");
});

test("the model list comes from the provider, marked with what is already imported", async () => {
  let authorization = "";
  const fakeFetch: typeof fetch = async (_url, init) => {
    authorization = String(
      (init?.headers as Record<string, string>).authorization || "",
    );
    return new Response(
      JSON.stringify({
        data: [
          { id: "gpt-coding-1", owned_by: "vendor", context_window: 128_000 },
          { id: "anthropic/claude-sonnet", display_name: "Sonnet" },
          { id: "gpt-coding-1" },
          { id: "   " },
        ],
      }),
      { status: 200, headers: { "content-type": "application/json" } },
    );
  };
  const { registry } = seedRegistry(fakeFetch);
  const models = await registry.upstreamModels("openai");
  assert.deepEqual(
    models.map((model: any) => [model.id, model.imported]),
    [
      ["anthropic/claude-sonnet", false],
      ["gpt-coding-1", true],
    ],
  );
  assert.equal(models[1].contextWindow, 128_000);
  assert.equal(models[0].displayName, "Sonnet");
  assert.equal(
    authorization,
    "Bearer sk-provider-secret-123456",
    "the credential is injected for the listing, as it is for a probe",
  );

  const failing = seedRegistry(
    async () => new Response("nope", { status: 500 }),
  );
  await assert.rejects(
    () => failing.registry.upstreamModels("openai"),
    /HTTP 500/,
  );
});

test("validation rejects unsafe endpoints and inconsistent model metadata", () => {
  assert.throws(
    () =>
      validateProviderInput({
        id: "provider",
        name: "Provider",
        protocol: "openai-compatible",
        baseUrl: "https://user:pass@example.test/v1",
        timeoutMs: 10_000,
      }),
    /cannot contain credentials/,
  );
  assert.throws(
    () => validateCapabilities({ ...capabilities, maxOutputTokens: 200_000 }),
    /no larger/,
  );
  assert.throws(
    () => validatePricing({ ...pricing, inputPerMillion: -1 }),
    /non-negative/,
  );
});

test("health probes inject secrets transiently and persist only redacted status", async () => {
  let authorization = "";
  let redirect = "";
  const fakeFetch: typeof fetch = async (_url, init) => {
    authorization = String(
      (init?.headers as Record<string, string>).authorization || "",
    );
    redirect = String(init?.redirect || "");
    return new Response(JSON.stringify({ data: [] }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };
  const { db, registry } = seedRegistry(fakeFetch);
  const provider = await registry.health("openai");
  assert.equal(authorization, "Bearer sk-provider-secret-123456");
  assert.equal(redirect, "error");
  assert.equal(provider.health.status, "healthy");
  assert.equal(JSON.stringify(provider).includes("sk-provider-secret"), false);
  const stored = db
    .prepare("SELECT health_error FROM gateway_providers WHERE id = 'openai'")
    .get() as { health_error: string };
  assert.equal(stored.health_error, "");
  registry.saveProvider(
    { baseUrl: "https://replacement.example.test/v1" },
    "openai",
  );
  assert.equal(registry.provider("openai").health.status, "unknown");
});

test("health failures redact recognizable secrets from persisted errors", async () => {
  const fakeFetch: typeof fetch = async () => {
    throw new Error("request with Bearer sk-provider-secret-123456 failed");
  };
  const { db, registry } = seedRegistry(fakeFetch);
  const provider = await registry.health("openai");
  assert.equal(provider.health.status, "unavailable");
  assert.match(provider.health.error, /\[REDACTED\]/);
  const stored = db
    .prepare("SELECT health_error FROM gateway_providers WHERE id = 'openai'")
    .get() as { health_error: string };
  assert.equal(stored.health_error.includes("sk-provider-secret"), false);
});

test("runtime configuration resolves upstream models and credentials only inside the callback", async () => {
  const { registry } = seedRegistry();
  let captured: any;
  const result = await registry.withRuntimeConfig(
    "fast",
    "codex",
    (config: any) => {
      captured = config;
      return "launched";
    },
  );
  assert.equal(result, "launched");
  assert.equal(captured.model, "gpt-coding-1");
  assert.equal(
    captured.environment.OPENAI_BASE_URL,
    "https://api.example.test/v1",
  );
  assert.equal(
    captured.environment.OPENAI_API_KEY,
    "sk-provider-secret-123456",
  );
  assert.equal(
    JSON.stringify(registry.list()).includes("sk-provider-secret"),
    false,
  );
});

test("a provider declares how it reaches an agent runtime, defaulting to what each protocol expects", () => {
  const { registry } = seedRegistry();
  assert.deepEqual(registry.provider("openai").runtimeEnv, {
    baseUrlVar: "OPENAI_BASE_URL",
    authVar: "OPENAI_API_KEY",
    wireApi: "responses",
    auth: "credential",
    extra: {},
  });

  registry.saveProvider({
    id: "anthropic",
    name: "Anthropic",
    protocol: "anthropic-compatible",
    baseUrl: "https://api.anthropic.test",
    timeoutMs: 5_000,
    enabled: true,
  });
  assert.deepEqual(registry.provider("anthropic").runtimeEnv, {
    baseUrlVar: "ANTHROPIC_BASE_URL",
    authVar: "ANTHROPIC_AUTH_TOKEN",
    wireApi: "responses",
    auth: "credential",
    extra: {},
  });

  registry.saveProvider({
    id: "router",
    name: "Team router",
    protocol: "custom",
    baseUrl: "https://router.test/v1",
    credentialId: "provider-key",
    timeoutMs: 5_000,
    enabled: true,
    runtimeEnv: {
      baseUrlVar: "ROUTER_BASE_URL",
      authVar: "ROUTER_API_KEY",
      wireApi: "responses",
      // A variable names a credential; its value lives in the vault and never in this row.
      extra: { ROUTER_PROFILE: "router-profile" },
    },
  });
  assert.deepEqual(registry.provider("router").runtimeEnv, {
    baseUrlVar: "ROUTER_BASE_URL",
    authVar: "ROUTER_API_KEY",
    wireApi: "responses",
    auth: "credential",
    extra: { ROUTER_PROFILE: "router-profile" },
  });
  assert.throws(
    () =>
      registry.saveProvider({
        id: "bad-wire",
        name: "Bad",
        protocol: "custom",
        baseUrl: "https://bad.test",
        timeoutMs: 5_000,
        runtimeEnv: { wireApi: "grpc" },
      }),
    /wire API/,
  );

  assert.throws(
    () =>
      registry.saveProvider({
        id: "bad-env",
        name: "Bad",
        protocol: "custom",
        baseUrl: "https://bad.test",
        timeoutMs: 5_000,
        runtimeEnv: { baseUrlVar: "lowercase" },
      }),
    /uppercase environment variable name/,
  );
  // A value cannot be written here at all, whatever the variable is called. Guessing from the name which ones
  // were secret was the old rule, and it was a guess: ORG_ID is not a secret until somebody's deployment says so.
  assert.throws(
    () =>
      registry.saveProvider({
        id: "bad-secret",
        name: "Bad",
        protocol: "custom",
        baseUrl: "https://bad.test",
        timeoutMs: 5_000,
        runtimeEnv: { extra: { OTHER_API_KEY: "a-plain-value" } },
      }),
    /must name a credential in the vault/,
  );
  assert.throws(
    () =>
      registry.saveProvider({
        id: "harmless-looking",
        name: "Bad",
        protocol: "custom",
        baseUrl: "https://bad.test",
        timeoutMs: 5_000,
        runtimeEnv: { extra: { ROUTER_PROFILE: "team" } },
      }),
    /must name a credential in the vault/,
  );
  assert.throws(
    () =>
      registry.saveProvider({
        id: "same-var",
        name: "Bad",
        protocol: "custom",
        baseUrl: "https://bad.test",
        timeoutMs: 5_000,
        runtimeEnv: { baseUrlVar: "SAME", authVar: "SAME" },
      }),
    /must differ/,
  );
});

test("runtime configuration hands the declared variables and their allow list to the launcher", async () => {
  const { registry } = seedRegistry();
  registry.saveProvider({
    id: "router",
    name: "Team router",
    protocol: "custom",
    baseUrl: "https://router.test/v1",
    credentialId: "provider-key",
    timeoutMs: 5_000,
    enabled: true,
    runtimeEnv: {
      baseUrlVar: "ROUTER_BASE_URL",
      authVar: "ROUTER_API_KEY",
      // The variable names a credential; the value it holds is "team", and it comes out of the vault.
      extra: { ROUTER_PROFILE: "router-profile" },
    },
  });
  registry.saveModel({
    id: "router-sonnet",
    providerId: "router",
    upstreamId: "anthropic/claude-sonnet",
    displayName: "Sonnet via the router",
    capabilities,
    enabled: true,
  });

  const seen = await registry.withRuntimeConfig(
    "router-sonnet",
    "claude-code",
    (config: any) => config,
  );
  assert.equal(seen.model, "anthropic/claude-sonnet");
  // A runtime that selects its endpoint from a config file is told which provider the route resolved to.
  assert.deepEqual(seen.provider, {
    id: "router",
    name: "Team router",
    protocol: "custom",
    baseUrl: "https://router.test/v1",
    authVar: "ROUTER_API_KEY",
    wireApi: "responses",
  });
  assert.deepEqual(seen.environment, {
    ROUTER_PROFILE: "team",
    ROUTER_BASE_URL: "https://router.test/v1",
    ROUTER_API_KEY: "sk-provider-secret-123456",
  });
  assert.deepEqual(seen.allowEnv, [
    "ROUTER_BASE_URL",
    "ROUTER_API_KEY",
    "ROUTER_PROFILE",
  ]);
  // Everything that came out of the vault is redacted, not only the one variable that happens to be the key:
  // whatever a deployment sealed, it sealed to keep, and the logs do not get to second-guess that.
  assert.deepEqual(seen.secretEnv, ["ROUTER_API_KEY", "ROUTER_PROFILE"]);

  const anthropic = await registry.withRuntimeConfig(
    "gpt-coding",
    "claude-code",
    (config: any) => config,
  );
  assert.deepEqual(anthropic.environment, {
    OPENAI_BASE_URL: "https://api.example.test/v1",
    OPENAI_API_KEY: "sk-provider-secret-123456",
  });
});

test("plaintext variables written before the vault was the only place are sealed into it", () => {
  const db = database();
  db.prepare("INSERT INTO gateway_credentials(id) VALUES (?)").run(
    "provider-key",
  );
  // A row as an older build wrote it: a value sitting in the clear in the provider's JSON column.
  const at = new Date().toISOString();
  db.prepare(
    `INSERT INTO gateway_providers(id,name,protocol,base_url,credential_id,timeout_ms,runtime_env,enabled,created_at,updated_at)
     VALUES (?,?,?,?,?,?,?,?,?,?)`,
  ).run(
    "legacy",
    "Legacy router",
    "custom",
    "https://router.test/v1",
    "provider-key",
    5_000,
    JSON.stringify({
      baseUrlVar: "ROUTER_BASE_URL",
      authVar: "ROUTER_API_KEY",
      wireApi: "responses",
      auth: "credential",
      extra: { ROUTER_PROFILE: "sk-should-never-have-been-here" },
    }),
    1,
    at,
    at,
  );

  const store = vault();
  const registry = createProviderRegistry(db, store, {});
  const sealedId = registry.provider("legacy").runtimeEnv.extra.ROUTER_PROFILE;

  // What is left in the row is a reference; the value is in the vault, and nowhere else.
  assert.notEqual(sealedId, "sk-should-never-have-been-here");
  assert.equal(store.resolve(sealedId), "sk-should-never-have-been-here");
  const stored = db
    .prepare("SELECT runtime_env FROM gateway_providers WHERE id = ?")
    .get("legacy") as any;
  assert.equal(
    stored.runtime_env.includes("sk-should-never-have-been-here"),
    false,
    "the plaintext must be gone from the database",
  );

  // Running it again finds nothing left to do, rather than sealing the reference a second time.
  createProviderRegistry(db, store, {});
  assert.equal(
    registry.provider("legacy").runtimeEnv.extra.ROUTER_PROFILE,
    sealedId,
  );
});
