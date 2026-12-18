import assert from "node:assert/strict";
import { test } from "node:test";
import { invariantMatrix, requiredInvariantsPass } from "../../../sdd/application/invariants.ts";
import { evidenceRecord } from "../../../sdd/contracts/artifacts.ts";
import { projectManifest } from "../../../sdd/contracts/project-config.ts";

const manifest = projectManifest.parse({
  schemaVersion: 0,
  revision: 5,
  project: { id: "pilot", name: "Pilot" },
  repositories: [
    { id: "main", path: ".", technologyProfile: "typescript" },
    { id: "aux", path: "aux", technologyProfile: "python" },
  ],
  technologyProfiles: [
    { id: "typescript", languages: ["typescript"] },
    { id: "python", languages: ["python"] },
  ],
  ticketTypes: [
    {
      id: "proposal",
      artifact: "agent_ticket",
      initialState: "draft",
      states: ["draft"],
    },
  ],
  workflows: [{ id: "delivery", file: "workflows/delivery.yaml" }],
  rules: [
    {
      id: "integrity",
      description: "Reconcile accounts before closing",
      ticketTypes: ["proposal"],
      severity: "required",
    },
  ],
  invariants: [
    {
      id: "reconciliation",
      statement: "Account totals must match",
      rules: ["integrity"],
      verificationMethod: "account-tests",
      scope: {
        repositories: ["main"],
        technologyProfiles: ["typescript"],
        modules: ["ledger"],
      },
    },
  ],
  policy: { id: "policy", capabilities: [] },
  retrieval: { maxDepth: 3, maxResults: 50 },
});

test("invariant applicability is scoped and only exact trusted verification satisfies a requirement", () => {
  const matrix = invariantMatrix(manifest, {
    workItem: "billing-ticket",
    repositories: ["main"],
    modules: ["ledger"],
  });
  assert.equal(matrix[0].applicability, "applicable");
  assert.equal(matrix[0].invariant.revision, manifest.revision);
  assert.equal(matrix[0].state, "unknown");
  const ref = { id: "result", revision: 1, contentHash: "a".repeat(64) };
  const receipt = evidenceRecord.parse({
    id: "receipt",
    artifact: ref,
    binding: {
      repository: "main",
      commit: "a".repeat(40),
      diffHash: "b".repeat(64),
      contextBundle: ref,
      environment: "local",
    },
    method: "workspace",
    result: "passed",
    trust: "trusted_executor",
    producer: "runner",
    workflow: ref,
    configuration: ref,
    observedAt: "2026-12-15T00:00:00Z",
  });
  const check = {
    invariant: matrix[0].invariant,
    method: "account-tests",
    result: "passed",
  } as const;
  assert.equal(requiredInvariantsPass(matrix, receipt), false);
  assert.equal(requiredInvariantsPass(matrix, { ...receipt, invariantChecks: [check] }), true);
  assert.equal(
    requiredInvariantsPass(matrix, {
      ...receipt,
      trust: "agent_reported",
      invariantChecks: [check],
    }),
    false,
  );
  assert.equal(
    requiredInvariantsPass(matrix, {
      ...receipt,
      invariantChecks: [check, check],
    }),
    false,
  );
  assert.equal(
    requiredInvariantsPass(matrix, {
      ...receipt,
      invariantChecks: [{ ...check, method: "elsewhere" }],
    }),
    false,
  );
  assert.equal(
    requiredInvariantsPass(matrix, {
      ...receipt,
      invariantChecks: [
        {
          ...check,
          invariant: { ...check.invariant, contentHash: "f".repeat(64) },
        },
      ],
    }),
    false,
  );

  const unresolved = invariantMatrix(manifest, {
    workItem: "billing-ticket",
    repositories: [],
    modules: [],
  });
  assert.equal(unresolved[0].applicability, "undetermined");
  assert.equal(
    requiredInvariantsPass(unresolved, {
      ...receipt,
      invariantChecks: [check],
    }),
    false,
  );
  const outside = invariantMatrix(manifest, {
    workItem: "billing-ticket",
    repositories: ["aux"],
    modules: ["other"],
  });
  assert.equal(outside[0].state, "not_applicable");
  assert.equal(requiredInvariantsPass(outside, receipt), true);
});
