import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
// @ts-expect-error production migrations intentionally live in JavaScript
import { openDb } from "../../../cli/domain.mjs";
import { createGatewayPersistence } from "../persistence/service.ts";
import { streamProvider } from "./adapters.ts";
import { createProxyService } from "./service.ts";

const encoder = new TextEncoder();
const streamResponse = (events: any[]) =>
  new Response(
    new ReadableStream({
      start(controller) {
        for (const event of events)
          controller.enqueue(
            encoder.encode(
              `data: ${typeof event === "string" ? event : JSON.stringify(event)}\r\n\r\n`,
            ),
          );
        controller.enqueue(encoder.encode("data: [DONE]\r\n\r\n"));
        controller.close();
      },
    }),
    { status: 200, headers: { "content-type": "text/event-stream" } },
  );

function setup() {
  const directory = mkdtempSync(join(tmpdir(), "vk-proxy-"));
  const previous = process.env.VIBE_KANBAN_DB;
  process.env.VIBE_KANBAN_DB = join(directory, "test.sqlite");
  const db = openDb();
  const persistence = createGatewayPersistence(db);
  const close = () => {
    db.close();
    if (previous === undefined) delete process.env.VIBE_KANBAN_DB;
    else process.env.VIBE_KANBAN_DB = previous;
    rmSync(directory, { recursive: true, force: true });
  };
  return { db, persistence, close };
}

test("OpenAI-compatible adapter normalizes text, tools, usage, preserves the base path, and strips gateway metadata", async () => {
  let requested = "";
  let body: any;
  const fetcher: any = async (url: any, init: any) => {
    requested = String(url);
    body = JSON.parse(init.body);
    return streamResponse([
      { choices: [{ delta: { content: "hello" } }] },
      {
        choices: [
          {
            delta: {
              tool_calls: [
                {
                  index: 0,
                  id: "call-1",
                  function: { name: "search", arguments: "{}" },
                },
              ],
            },
          },
        ],
      },
      {
        choices: [],
        usage: {
          prompt_tokens: 10,
          completion_tokens: 3,
          prompt_tokens_details: { cached_tokens: 2 },
        },
      },
    ]);
  };
  const events = [];
  for await (const event of streamProvider(
    {
      protocol: "openai-compatible",
      baseUrl: "https://example.test/v1",
      upstreamId: "model",
      timeoutMs: 1000,
    },
    {
      messages: [{ role: "user", content: "hi" }],
      ticket_id: 12,
      routing_context: { secret: "internal" },
    },
    new AbortController().signal,
    fetcher,
  ))
    events.push(event);
  assert.equal(requested, "https://example.test/v1/chat/completions");
  assert.equal(body.ticket_id, undefined);
  assert.equal(body.routing_context, undefined);
  assert.deepEqual(
    events.map((event: any) => event.type),
    ["output.delta", "tool.activity", "usage.updated"],
  );
  assert.equal(events[2].payload.cachedInputTokens, 2);
});

test("Anthropic-compatible adapter maps message events without bearer leakage", async () => {
  let headers: any;
  const fetcher: any = async (_url: any, init: any) => {
    headers = init.headers;
    return streamResponse([
      {
        type: "message_start",
        message: { usage: { input_tokens: 4, cache_read_input_tokens: 1 } },
      },
      { type: "content_block_delta", delta: { text: "hi" } },
      { type: "message_delta", usage: { output_tokens: 2 } },
    ]);
  };
  const events = [];
  for await (const event of streamProvider(
    {
      protocol: "anthropic-compatible",
      baseUrl: "https://example.test/v1/",
      secret: "secret",
      upstreamId: "claude",
      timeoutMs: 1000,
    },
    { messages: [{ role: "user", content: "hi" }] },
    new AbortController().signal,
    fetcher,
  ))
    events.push(event);
  assert.equal(headers["x-api-key"], "secret");
  assert.equal(headers.authorization, undefined);
  const output = events.find((event: any) => event.type === "output.delta");
  assert.ok(output);
  assert.equal(output.payload.delta, "hi");
  assert.equal(
    events.filter((event: any) => event.type === "usage.updated").length,
    2,
  );
});

test("proxy persists streaming output, settled cost, and pre-output fallback", async () => {
  const { persistence, close } = setup();
  try {
    const models: any = {
      a: {
        id: "a",
        providerId: "pa",
        pricing: {
          inputPerMillion: 1,
          outputPerMillion: 2,
          cachedInputPerMillion: 0.5,
        },
      },
      b: {
        id: "b",
        providerId: "pb",
        pricing: {
          inputPerMillion: 1,
          outputPerMillion: 2,
          cachedInputPerMillion: 0.5,
        },
      },
    };
    const registry: any = {
      list: () => ({ models: Object.values(models), routes: [] }),
      resolve: (id: string) => ({ model: models[id] }),
      withProxyConfig: async (id: string, action: any) =>
        action({
          protocol: "openai-compatible",
          baseUrl: `https://${id}.test/v1/`,
          upstreamId: id,
          timeoutMs: 1000,
          model: models[id],
        }),
    };
    const routing: any = {
      list: () => [{ id: "auto", enabled: true }],
      preview: () => ({
        mode: "automatic",
        policyId: "auto",
        selected: { modelId: "a" },
        candidates: [
          { modelId: "a", eligible: true },
          { modelId: "b", eligible: true },
        ],
        reason: "fallback",
      }),
    };
    const fetcher: any = async (url: any) =>
      String(url).includes("a.test")
        ? new Response("busy", { status: 503 })
        : streamResponse([
            { choices: [{ delta: { content: "ok" } }] },
            {
              choices: [],
              usage: {
                prompt_tokens: 10,
                completion_tokens: 5,
                prompt_tokens_details: { cached_tokens: 2 },
              },
            },
          ]);
    const service = createProxyService(registry, routing, persistence, {
      fetcher,
    });
    const events = [];
    for await (const event of service.execute(
      {
        model: "auto",
        messages: [{ role: "user", content: "hello" }],
        idempotency_key: "once",
      },
      new AbortController().signal,
    ))
      events.push(event);
    assert.equal(
      events.find((event: any) => event.type === "output.delta").payload.delta,
      "ok",
    );
    const runId = events[0].runId;
    assert.equal(persistence.run(runId).status, "completed");
    assert.equal(persistence.repository.usage(runId).totalTokens, 15);
    assert.ok(persistence.repository.usage(runId).estimatedCostUsd > 0);
    assert.equal(
      persistence
        .events(runId)
        .filter((event: any) => event.type === "run.error").length,
      1,
    );
  } finally {
    close();
  }
});

test("proxy rechecks fallback limits and attributes the run to the selected fallback", async () => {
  const { db, persistence, close } = setup();
  try {
    const at = new Date().toISOString();
    for (const id of ["pa", "pb"])
      db.prepare(
        "INSERT INTO gateway_providers(id,name,protocol,base_url,timeout_ms,enabled,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)",
      ).run(
        id,
        id,
        "openai-compatible",
        `https://${id}.test/v1`,
        1000,
        1,
        at,
        at,
      );
    db.prepare(
      "INSERT INTO gateway_models(id,provider_id,upstream_id,display_name,capabilities,enabled,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)",
    ).run("a", "pa", "a", "A", "{}", 1, at, at);
    db.prepare(
      "INSERT INTO gateway_models(id,provider_id,upstream_id,display_name,capabilities,enabled,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)",
    ).run("b", "pb", "b", "B", "{}", 1, at, at);
    const models: any = {
      a: { id: "a", providerId: "pa" },
      b: { id: "b", providerId: "pb" },
    };
    const registry: any = {
      list: () => ({ models: Object.values(models), routes: [] }),
      resolve: (id: string) => ({ model: models[id] }),
      withProxyConfig: async (id: string, action: any) =>
        action({
          protocol: "openai-compatible",
          baseUrl: `https://${id}.test/v1/`,
          upstreamId: id,
          timeoutMs: 1000,
          model: models[id],
        }),
    };
    const routing: any = {
      list: () => [{ id: "auto", enabled: true }],
      preview: () => ({
        mode: "automatic",
        policyId: "auto",
        selected: { modelId: "a" },
        candidates: [
          { modelId: "a", eligible: true },
          { modelId: "b", eligible: true },
        ],
        reason: "fallback",
      }),
    };
    const checked: string[] = [];
    const operations = {
      settings: () => ({ maxRetries: 2 }),
      assertAllowed: (context: any) => {
        checked.push(context.modelId);
        if (context.modelId === "a")
          throw Object.assign(new Error("provider concurrency limit"), {
            code: "concurrency_exceeded",
          });
      },
    };
    const service = createProxyService(registry, routing, persistence, {
      operations,
      fetcher: async () =>
        streamResponse([{ choices: [{ delta: { content: "fallback" } }] }]),
    });
    const events = [];
    for await (const event of service.execute(
      { model: "auto", messages: [{ role: "user", content: "hello" }] },
      new AbortController().signal,
    ))
      events.push(event);
    const run = persistence.run(events[0].runId);
    assert.deepEqual(checked, ["a", "b"]);
    assert.equal(run.providerId, "pb");
    assert.equal(run.modelId, "b");
    assert.equal(
      events.find((event: any) => event.type === "output.delta").payload.delta,
      "fallback",
    );
    assert.equal(
      persistence
        .events(run.id)
        .filter((event: any) => event.type === "limit.rejected").length,
      1,
    );
  } finally {
    close();
  }
});

test("malformed streams fail and cancellation reaches a terminal state", async () => {
  const malformed: any = async () => streamResponse(["{bad json"]);
  await assert.rejects(async () => {
    for await (const _event of streamProvider(
      {
        protocol: "openai-compatible",
        baseUrl: "https://example.test/v1/",
        upstreamId: "m",
        timeoutMs: 1000,
      },
      { messages: [] },
      new AbortController().signal,
      malformed,
    )) {
    }
  }, /JSON/);
  const controller = new AbortController();
  controller.abort();
  const aborted: any = async (_url: any, init: any) => {
    throw init.signal.reason;
  };
  await assert.rejects(async () => {
    for await (const _event of streamProvider(
      {
        protocol: "openai-compatible",
        baseUrl: "https://example.test/v1/",
        upstreamId: "m",
        timeoutMs: 1000,
      },
      { messages: [] },
      controller.signal,
      aborted,
    )) {
    }
  });
});

test("provider timeout rejects instead of treating an aborted stream as successful EOF", async () => {
  const hanging: any = async (_url: any, init: any) =>
    new Response(
      new ReadableStream({
        start(controller) {
          init.signal.addEventListener("abort", () => controller.close(), {
            once: true,
          });
        },
      }),
      { status: 200, headers: { "content-type": "text/event-stream" } },
    );
  await assert.rejects(
    async () => {
      for await (const _event of streamProvider(
        {
          protocol: "openai-compatible",
          baseUrl: "https://example.test/v1/",
          upstreamId: "m",
          timeoutMs: 5,
        },
        { messages: [] },
        new AbortController().signal,
        hanging,
      )) {
      }
    },
    (error: any) => error?.name === "AbortError",
  );
});

test("cancelling a persisted proxy run aborts its in-flight upstream stream", async () => {
  const { db, persistence, close } = setup();
  try {
    const at = new Date().toISOString();
    db.prepare(
      "INSERT INTO gateway_providers(id,name,protocol,base_url,timeout_ms,enabled,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)",
    ).run("p", "P", "openai-compatible", "https://p.test/v1", 1000, 1, at, at);
    db.prepare(
      "INSERT INTO gateway_models(id,provider_id,upstream_id,display_name,capabilities,enabled,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)",
    ).run("m", "p", "m", "M", "{}", 1, at, at);
    const model = { id: "m", providerId: "p" };
    const registry: any = {
      list: () => ({ models: [model], routes: [] }),
      resolve: () => ({ model }),
      withProxyConfig: async (_id: string, action: any) =>
        action({
          protocol: "openai-compatible",
          baseUrl: "https://p.test/v1",
          upstreamId: "m",
          timeoutMs: 1000,
          model,
        }),
    };
    const routing: any = { list: () => [] };
    let aborted = false;
    const fetcher: any = async (_url: any, init: any) =>
      new Response(
        new ReadableStream({
          start(controller) {
            controller.enqueue(
              encoder.encode(
                'data: {"choices":[{"delta":{"content":"first"}}]}\n\n',
              ),
            );
            init.signal.addEventListener(
              "abort",
              () => {
                aborted = true;
                controller.error(init.signal.reason);
              },
              { once: true },
            );
          },
        }),
        { status: 200, headers: { "content-type": "text/event-stream" } },
      );
    const service = createProxyService(registry, routing, persistence, {
      fetcher,
    });
    const iterator = service.execute(
      { model: "m", messages: [{ role: "user", content: "hi" }] },
      new AbortController().signal,
    );
    const first = await iterator.next();
    assert.equal(first.value.type, "output.delta");
    persistence.cancelRun(first.value.runId);
    await assert.rejects(() => iterator.next());
    assert.equal(aborted, true);
    assert.equal(persistence.run(first.value.runId).status, "cancelled");
  } finally {
    close();
  }
});
