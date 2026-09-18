import assert from "node:assert/strict";
import test from "node:test";
import type {
  GatewayEvent,
  GatewayRequest,
  PublicGatewayError,
  RouteSelection,
} from "./contracts.ts";
import { assertSafePublicValue } from "./security.ts";

test("manual routes preserve the requested model and decision evidence", () => {
  const request = {
    id: "request-1",
    route: { mode: "manual", modelId: "claude-sonnet" },
    messages: [{ role: "user", content: "Plan this task" }],
    stream: true,
  } satisfies GatewayRequest;
  const selection = {
    mode: "manual",
    requestedModel: request.route.modelId,
    providerId: "anthropic",
    modelId: "claude-sonnet",
    candidates: [
      {
        providerId: "anthropic",
        modelId: "claude-sonnet",
        eligible: true,
        reason: "manually pinned",
      },
    ],
    reason: "manual selections cannot be silently overridden",
  } satisfies RouteSelection;

  assert.equal(selection.requestedModel, selection.modelId);
  assert.match(selection.reason, /cannot be silently overridden/);
});

test("automatic route events retain policy and candidate attribution", () => {
  const selection = {
    mode: "automatic",
    requestedPolicy: "balanced-coding",
    providerId: "openai",
    modelId: "codex",
    candidates: [
      {
        providerId: "openai",
        modelId: "codex",
        eligible: true,
        reason: "healthy and tool-capable",
      },
      {
        providerId: "anthropic",
        modelId: "claude",
        eligible: false,
        reason: "concurrency limit reached",
      },
    ],
    reason: "first eligible fallback target",
  } satisfies RouteSelection;
  const event = {
    type: "route.selected",
    sequence: 2,
    at: "2026-09-16T00:00:00.000Z",
    runId: "run-1",
    selection,
  } satisfies GatewayEvent;

  assert.equal(event.selection.requestedPolicy, "balanced-coding");
  assert.equal(event.selection.candidates.length, 2);
});

test("terminal usage events carry settled totals and estimated cost", () => {
  const event = {
    type: "run.completed",
    sequence: 9,
    at: "2026-09-16T00:00:10.000Z",
    runId: "run-1",
    finishReason: "stop",
    usage: {
      inputTokens: 100,
      outputTokens: 25,
      cachedInputTokens: 10,
      totalTokens: 125,
      estimatedCostUsd: 0.0042,
      final: true,
    },
  } satisfies GatewayEvent;

  assert.equal(
    event.usage.totalTokens,
    event.usage.inputTokens + event.usage.outputTokens,
  );
  assert.equal(event.usage.final, true);
  assertSafePublicValue(event);
});

test("public errors use the stable taxonomy without leaking upstream secrets", () => {
  const error = {
    code: "upstream_rate_limited",
    message: "The selected provider is temporarily rate limited.",
    retryable: true,
    providerId: "provider-1",
    modelId: "model-1",
    runId: "run-1",
  } satisfies PublicGatewayError;

  assert.equal(error.retryable, true);
  assertSafePublicValue(error);
});
