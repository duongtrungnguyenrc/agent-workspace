import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
// @ts-expect-error production migrations intentionally live in JavaScript
import { openDb } from "../../../cli/domain.mjs";
import { evaluateRouting } from "./evaluator.ts";
import { createRoutingService } from "./service.ts";

const candidate = (modelId: string, extra: any = {}) => ({
  providerId: `provider-${modelId}`,
  modelId,
  enabled: true,
  healthy: true,
  available: true,
  active: 0,
  capabilities: { streaming: true, tools: true, contextWindow: 128000 },
  estimatedCostUsd: 0.1,
  ...extra,
});

test("manual pins are never overridden and exclusions are explainable", () => {
  const result = evaluateRouting({
    policy: {
      id: "auto",
      strategy: "fallback",
      targets: [{ modelId: "a" }, { modelId: "b" }],
      requirements: {},
    },
    candidates: [candidate("a"), candidate("b")],
    manual: { modelId: "b" },
  });
  assert.equal(result.selected.modelId, "b");
  assert.equal(result.mode, "manual");
  assert.match(result.reason, /manual/);
  assert.throws(
    () =>
      evaluateRouting({
        policy: {
          strategy: "fixed",
          targets: [{ modelId: "a" }],
          requirements: { tools: true },
          maxConcurrency: 1,
        },
        candidates: [candidate("a", { active: 1 })],
      }),
    /concurrency limit reached/,
  );
});

test("a learned policy prefers what has actually finished here, and still tries what it has not", () => {
  const outcome = (runs: number, failures: number, avgCostUsd = 0) => ({
    runs,
    failures,
    successRate: runs ? (runs - failures) / runs : 0,
    avgCostUsd,
    avgLatencyMs: 0,
  });
  const policy = {
    id: "learned",
    strategy: "learned",
    targets: [{ modelId: "flaky" }, { modelId: "steady" }, { modelId: "new" }],
    requirements: {},
  };

  // The first target in the list is the one that keeps failing, so it is not the one chosen.
  const chosen = evaluateRouting({
    policy,
    candidates: [
      candidate("flaky", { outcome: outcome(10, 7) }),
      candidate("steady", { outcome: outcome(10, 0) }),
      candidate("new", { outcome: undefined }),
    ],
  });
  assert.equal(chosen.selected.modelId, "steady");
  assert.match(
    chosen.reason,
    /learned policy selected model:steady from 10 recorded runs \(100% finished\)/,
  );

  // A target with almost no history still beats one that is proven bad, so a new model gets a chance.
  const exploring = evaluateRouting({
    policy,
    candidates: [
      candidate("flaky", { outcome: outcome(10, 9) }),
      candidate("new", { outcome: outcome(1, 0) }),
    ],
  });
  assert.equal(exploring.selected.modelId, "new");

  // Between two equally reliable targets the cheaper one wins.
  const thrifty = evaluateRouting({
    policy: {
      ...policy,
      targets: [{ modelId: "pricey" }, { modelId: "cheap" }],
    },
    candidates: [
      candidate("pricey", { outcome: outcome(20, 0, 0.9) }),
      candidate("cheap", { outcome: outcome(20, 0, 0.05) }),
    ],
  });
  assert.equal(thrifty.selected.modelId, "cheap");
});

test("weighted and capability policies select deterministically", () => {
  const weighted = evaluateRouting({
    policy: {
      id: "weighted",
      strategy: "weighted",
      targets: [
        { modelId: "a", weight: 1 },
        { modelId: "b", weight: 3 },
      ],
      requirements: {},
    },
    candidates: [candidate("a"), candidate("b")],
    seed: 0.75,
  });
  assert.equal(weighted.selected.modelId, "b");
  const capability = evaluateRouting({
    policy: {
      id: "cap",
      strategy: "capability",
      targets: [{ modelId: "a" }, { modelId: "b" }],
      requirements: { tools: true },
    },
    candidates: [
      candidate("a"),
      candidate("b", {
        capabilities: { tools: true, streaming: true, contextWindow: 200000 },
      }),
    ],
  });
  assert.equal(capability.selected.modelId, "b");
  assert.throws(
    () =>
      evaluateRouting({
        policy: {
          strategy: "capability",
          targets: [{ modelId: "a" }],
          requirements: { contextWindow: 200000 },
        },
        candidates: [candidate("a")],
      }),
    /contextWindow below/,
  );
});

test("policy CRUD validates targets and previews provider and runtime candidates", () => {
  const directory = mkdtempSync(join(tmpdir(), "vk-routing-"));
  const previous = process.env.VIBE_KANBAN_DB;
  process.env.VIBE_KANBAN_DB = join(directory, "test.sqlite");
  const db = openDb();
  const registry = {
    list: () => ({
      providers: [
        { id: "provider-a", enabled: true, health: { status: "healthy" } },
      ],
      models: [
        {
          id: "a",
          providerId: "provider-a",
          enabled: true,
          capabilities: { streaming: true, tools: true, contextWindow: 128000 },
        },
      ],
      routes: [],
    }),
  };
  const runtimes = { list: () => [{ id: "codex", available: true }] };
  try {
    const service = createRoutingService(db, registry, runtimes);
    const policy = service.save({
      id: "balanced",
      name: "Balanced",
      strategy: "fallback",
      targets: [{ modelId: "a" }, { runtimeId: "codex" }],
      requirements: { tools: true },
      maxConcurrency: 2,
      enabled: true,
    });
    assert.ok(policy);
    assert.equal(
      service.save({ name: "Updated" }, policy.id)?.strategy,
      "fallback",
    );
    assert.equal(
      service.preview({ policyId: policy.id }).selected.modelId,
      "a",
    );
    assert.throws(
      () =>
        service.save({
          name: "Bad",
          strategy: "fixed",
          targets: [{ modelId: "missing" }],
        }),
      /unknown model/,
    );
    assert.equal(service.remove(policy.id).deleted, true);
    assert.throws(
      () => service.save({ name: "Missing" }, policy.id),
      /not found/,
    );
  } finally {
    db.close();
    if (previous === undefined) delete process.env.VIBE_KANBAN_DB;
    else process.env.VIBE_KANBAN_DB = previous;
    rmSync(directory, { recursive: true, force: true });
  }
});
