import type { z } from "zod";
import type {
  managedPolicyDecision,
  policyReason,
} from "../contracts/policy.ts";
import type { ProjectManifest } from "../contracts/project-config.ts";

type Reason = z.output<typeof policyReason>;
type Decision = z.output<typeof managedPolicyDecision>;
type Capability = ProjectManifest["policy"]["capabilities"][number];

export function policyDecision(
  outcome: Decision["outcome"],
  reason: Reason,
): Decision {
  return { outcome, reason, enforcement: "managed" };
}

export function evaluateManagedEffect(input: {
  requested: string;
  declared: string;
  action: string;
  capability?: Capability;
  ready: boolean;
  verifiedRepository?: string;
}): Decision {
  const rule = input.capability;
  if (input.requested !== input.declared)
    return policyDecision("deny", "step_capability_mismatch");
  if (
    !rule ||
    rule.id !== input.declared ||
    rule.kind === "read" ||
    !rule.approvalRequired
  )
    return policyDecision("deny", "capability_not_declared");
  if (rule.actions && !rule.actions.includes(input.action))
    return policyDecision("deny", "executor_action_not_allowed");
  if (!input.ready) return policyDecision("deny", "context_or_approval_stale");
  if (rule.kind === "deliver") {
    if (!input.verifiedRepository)
      return policyDecision("deny", "delivery_evidence_unavailable");
    if (
      rule.repositories &&
      !rule.repositories.includes(input.verifiedRepository)
    )
      return policyDecision("deny", "repository_not_allowed");
  }
  return policyDecision("allow", "capability_granted");
}

export function evaluateDeliveryPaths(
  changed: readonly string[],
  allowed?: readonly string[],
): Decision {
  for (const path of changed) {
    const parts = path.split("/");
    if (
      path.includes("\\") ||
      path.includes("\0") ||
      parts.some((part) => !part || part === "." || part === "..")
    )
      return policyDecision("deny", "invalid_repository_path");
    if (parts.some((part) => part.toLowerCase() === ".sdd"))
      return policyDecision("deny", "protected_configuration");
    if (
      allowed &&
      !allowed.some(
        (prefix) =>
          prefix === "." || prefix === path || path.startsWith(`${prefix}/`),
      )
    )
      return policyDecision("deny", "delivery_path_not_allowed");
  }
  return policyDecision("allow", "delivery_paths_allowed");
}

export function evaluateManagedTool(
  enabled: boolean,
  matchesCheckpoint: boolean,
): Decision {
  if (!matchesCheckpoint) return policyDecision("deny", "checkpoint_changed");
  return enabled
    ? policyDecision("allow", "capability_granted")
    : policyDecision("deny", "tool_not_enabled");
}
