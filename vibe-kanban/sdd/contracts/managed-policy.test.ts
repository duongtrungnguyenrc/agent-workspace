import assert from "node:assert/strict";
import { test } from "node:test";
import {
  evaluateDeliveryPaths,
  evaluateManagedEffect,
} from "../application/managed-policy.ts";

test("managed effect decisions require the pinned capability, executor action and delivery repository", () => {
  const input = {
    requested: "git-delivery",
    declared: "git-delivery",
    action: "delivery",
    ready: true,
    verifiedRepository: "local",
    capability: {
      id: "git-delivery",
      kind: "deliver" as const,
      approvalRequired: true,
      actions: ["delivery"],
      repositories: ["local"],
    },
  };
  const allowed = evaluateManagedEffect(input);
  assert.deepEqual(allowed, {
    outcome: "allow",
    reason: "capability_granted",
    enforcement: "managed",
  });
  assert.deepEqual(evaluateManagedEffect(input), allowed);
  assert.equal(
    evaluateManagedEffect({ ...input, ready: false }).reason,
    "context_or_approval_stale",
  );
  assert.equal(
    evaluateManagedEffect({ ...input, requested: "other" }).reason,
    "step_capability_mismatch",
  );
  assert.equal(
    evaluateManagedEffect({ ...input, action: "unlisted" }).reason,
    "executor_action_not_allowed",
  );
  assert.equal(
    evaluateManagedEffect({ ...input, verifiedRepository: "outside" }).reason,
    "repository_not_allowed",
  );
  assert.equal(
    evaluateManagedEffect({ ...input, capability: undefined }).reason,
    "capability_not_declared",
  );
  assert.equal(
    evaluateManagedEffect({ ...input, verifiedRepository: undefined }).reason,
    "delivery_evidence_unavailable",
  );
});

test("delivery path policy matches directory boundaries and protects configuration", () => {
  assert.equal(
    evaluateDeliveryPaths(["src/index.ts", "src/assets/icon.png"], ["src"])
      .outcome,
    "allow",
  );
  assert.equal(
    evaluateDeliveryPaths(["src-sibling/index.ts"], ["src"]).reason,
    "delivery_path_not_allowed",
  );
  assert.equal(
    evaluateDeliveryPaths(["nested/.SDD/project.yaml"], ["."]).reason,
    "protected_configuration",
  );
  for (const path of [
    "../outside",
    "/absolute",
    "src/../spec",
    "src\\nested",
    "src//files",
  ]) {
    assert.equal(
      evaluateDeliveryPaths([path]).reason,
      "invalid_repository_path",
    );
  }
});
