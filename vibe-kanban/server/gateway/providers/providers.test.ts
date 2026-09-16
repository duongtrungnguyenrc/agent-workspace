import assert from "node:assert/strict";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";
import { createProviderRegistry } from "./service.ts";
import { createProviderRepository } from "./repository.ts";
import { validateCapabilities, validatePricing, validateProviderInput } from "./validation.ts";

function database() {
  const db = new DatabaseSync(":memory:");
  db.exec(`
    PRAGMA foreign_keys = ON;
    CREATE TABLE gateway_credentials (id TEXT PRIMARY KEY);
    CREATE TABLE gateway_providers (id TEXT PRIMARY KEY, name TEXT NOT NULL, protocol TEXT NOT NULL, base_url TEXT NOT NULL, credential_id TEXT REFERENCES gateway_credentials(id) ON DELETE SET NULL, timeout_ms INTEGER NOT NULL DEFAULT 30000, enabled INTEGER NOT NULL DEFAULT 1, health_status TEXT NOT NULL DEFAULT 'unknown', health_checked_at TEXT, health_latency_ms INTEGER, health_error TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
    CREATE TABLE gateway_models (id TEXT PRIMARY KEY, provider_id TEXT NOT NULL REFERENCES gateway_providers(id) ON DELETE CASCADE, upstream_id TEXT NOT NULL, display_name TEXT NOT NULL, capabilities TEXT NOT NULL, pricing TEXT, enabled INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, UNIQUE(provider_id, upstream_id));
    CREATE TABLE gateway_routes (id TEXT PRIMARY KEY, name TEXT NOT NULL, model_id TEXT NOT NULL REFERENCES gateway_models(id) ON DELETE CASCADE, description TEXT NOT NULL DEFAULT '', enabled INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
  `);
  return db;
}

function vault(secret = "sk-provider-secret-123456") {
  return {
    list: () => [{ id: "provider-key", label: "Provider key", present: true, version: 1, hint: "sk-...3456", createdAt: "2026-01-01", updatedAt: "2026-01-01" }],
    withCredential: async (_id: string, action: (value: string) => unknown) => action(secret),
  };
}

const capabilities = { contextWindow: 128_000, maxOutputTokens: 16_384, streaming: true, tools: true, vision: true, reasoning: true };
const pricing = { currency: "USD", inputPerMillion: 2.5, outputPerMillion: 10, cachedInputPerMillion: 0.25 };

function seedRegistry(fetcher?: typeof fetch) {
  const db = database();
  db.prepare("INSERT INTO gateway_credentials(id) VALUES (?)").run("provider-key");
  const registry = createProviderRegistry(db, vault(), { fetcher });
  registry.saveProvider({ id: "openai", name: "OpenAI", protocol: "openai-compatible", baseUrl: "https://api.example.test/v1/", credentialId: "provider-key", timeoutMs: 5_000, enabled: true });
  registry.saveModel({ id: "gpt-coding", providerId: "openai", upstreamId: "gpt-coding-1", displayName: "GPT Coding", capabilities, pricing, enabled: true });
  registry.saveRoute({ id: "fast", name: "Fast coding", modelId: "gpt-coding", description: "Low latency route", enabled: true });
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

test("validation rejects unsafe endpoints and inconsistent model metadata", () => {
  assert.throws(() => validateProviderInput({ id: "provider", name: "Provider", protocol: "openai-compatible", baseUrl: "https://user:pass@example.test/v1", timeoutMs: 10_000 }), /cannot contain credentials/);
  assert.throws(() => validateCapabilities({ ...capabilities, maxOutputTokens: 200_000 }), /no larger/);
  assert.throws(() => validatePricing({ ...pricing, inputPerMillion: -1 }), /non-negative/);
});

test("health probes inject secrets transiently and persist only redacted status", async () => {
  let authorization = "";
  let redirect = "";
  const fakeFetch: typeof fetch = async (_url, init) => {
    authorization = String((init?.headers as Record<string, string>).authorization || "");
    redirect = String(init?.redirect || "");
    return new Response(JSON.stringify({ data: [] }), { status: 200, headers: { "content-type": "application/json" } });
  };
  const { db, registry } = seedRegistry(fakeFetch);
  const provider = await registry.health("openai");
  assert.equal(authorization, "Bearer sk-provider-secret-123456");
  assert.equal(redirect, "error");
  assert.equal(provider.health.status, "healthy");
  assert.equal(JSON.stringify(provider).includes("sk-provider-secret"), false);
  const stored = db.prepare("SELECT health_error FROM gateway_providers WHERE id = 'openai'").get() as { health_error: string };
  assert.equal(stored.health_error, "");
  registry.saveProvider({ baseUrl: "https://replacement.example.test/v1" }, "openai");
  assert.equal(registry.provider("openai").health.status, "unknown");
});

test("health failures redact recognizable secrets from persisted errors", async () => {
  const fakeFetch: typeof fetch = async () => { throw new Error("request with Bearer sk-provider-secret-123456 failed"); };
  const { db, registry } = seedRegistry(fakeFetch);
  const provider = await registry.health("openai");
  assert.equal(provider.health.status, "unavailable");
  assert.match(provider.health.error, /\[REDACTED\]/);
  const stored = db.prepare("SELECT health_error FROM gateway_providers WHERE id = 'openai'").get() as { health_error: string };
  assert.equal(stored.health_error.includes("sk-provider-secret"), false);
});

test("runtime configuration resolves upstream models and credentials only inside the callback", async () => {
  const { registry } = seedRegistry();
  let captured: any;
  const result = await registry.withRuntimeConfig("fast", "codex", (config: any) => {
    captured = config;
    return "launched";
  });
  assert.equal(result, "launched");
  assert.equal(captured.model, "gpt-coding-1");
  assert.equal(captured.environment.OPENAI_BASE_URL, "https://api.example.test/v1");
  assert.equal(captured.environment.OPENAI_API_KEY, "sk-provider-secret-123456");
  assert.equal(JSON.stringify(registry.list()).includes("sk-provider-secret"), false);
});
