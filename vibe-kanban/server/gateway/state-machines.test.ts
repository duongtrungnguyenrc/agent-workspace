import assert from "node:assert/strict";
import test from "node:test";
import {
  assertTransition,
  canTransitionAgentSession,
  canTransitionExecutionLease,
  canTransitionProxyRun,
  isAgentSessionTerminal,
  isProxyRunTerminal,
} from "./state-machines.ts";
import {
  assertSafePublicValue,
  containsSensitiveKey,
  GATEWAY_SECURITY_INVARIANTS,
  maskedCredential,
} from "./security.ts";

test("proxy runs cannot fallback after streaming begins", () => {
  assert.equal(canTransitionProxyRun("routing", "connecting"), true);
  assert.equal(canTransitionProxyRun("streaming", "connecting"), false);
  assert.equal(isProxyRunTerminal("completed"), true);
});

test("agent sessions model user input and restart recovery", () => {
  assert.equal(canTransitionAgentSession("running", "waiting_for_input"), true);
  assert.equal(canTransitionAgentSession("waiting_for_input", "running"), true);
  assert.equal(canTransitionAgentSession("interrupted", "starting"), true);
  assert.equal(canTransitionAgentSession("completed", "starting"), false);
  assert.equal(isAgentSessionTerminal("cancelled"), true);
});

test("expired execution leases may return to the pending queue", () => {
  assert.equal(canTransitionExecutionLease("leased", "expired"), true);
  assert.equal(canTransitionExecutionLease("expired", "pending"), true);
  assert.equal(canTransitionExecutionLease("completed", "pending"), false);
});

test("invalid transitions fail with an auditable message", () => {
  assert.throws(
    () =>
      assertTransition(
        "proxy run",
        "streaming",
        "connecting",
        canTransitionProxyRun,
      ),
    /invalid proxy run transition: streaming -> connecting/,
  );
});

test("public gateway values reject secret-shaped keys recursively", () => {
  assert.equal(containsSensitiveKey({ provider: { apiKey: "secret" } }), true);
  assert.equal(
    containsSensitiveKey({ credential: { label: "OpenAI", present: true } }),
    true,
  );
  assert.throws(
    () =>
      assertSafePublicValue({ headers: { authorization: "Bearer secret" } }),
    /sensitive key/,
  );
  assert.doesNotThrow(() =>
    assertSafePublicValue(
      maskedCredential("OpenAI", true, "2026-09-16T00:00:00.000Z"),
    ),
  );
  assert.ok(GATEWAY_SECURITY_INVARIANTS.length >= 6);
});
