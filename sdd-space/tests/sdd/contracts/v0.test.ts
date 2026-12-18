import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { z } from "zod";
import { validateWorkflow, workflowValidationSchemas } from "../../../sdd/application/validate-workflow.ts";
import { workflowValidationInterfaces, workflowValidationPath } from "../../../sdd/interfaces/workflow-validation.ts";
import {
  contextBundle,
  errorEnvelope,
  evidence,
  eventEnvelope,
  executableTicket,
  inferredClaimInput,
  pagination,
  sourceTicket,
  workflow,
  workItemInput,
} from "../../../sdd/contracts/v0.ts";

const fixture = JSON.parse(
  readFileSync(new URL("../../fixtures/.sdd/ticket-to-delivery.json", import.meta.url), "utf8"),
);
const ref = { id: "work-1", revision: 1, contentHash: "a".repeat(64) };

test("workflow fixtures validate and report precise reference diagnostics", () => {
  const parsed = workflow.parse(fixture);
  assert.deepEqual(parsed.steps.at(-1)?.transitions, []);
  const invalid = structuredClone(fixture);
  invalid.steps[0].transitions[0].to = "unknown";
  invalid.steps[1].id = invalid.steps[0].id;
  invalid.start = "missing";
  const result = workflow.safeParse(invalid);
  assert.equal(result.success, false);
  assert.deepEqual(
    result.error?.issues.map(({ path }) => path),
    [["steps", 1, "id"], ["start"], ["steps", 0, "transitions", 0, "to"]],
  );
});

test("work items can be local or cite multiple exact source revisions", () => {
  const item = { title: "Local request", description: "Add a status view" };
  assert.deepEqual(workItemInput.parse(item).sources, []);
  const sources = [ref, { ...ref, revision: 2, contentHash: "b".repeat(64) }];
  assert.deepEqual(workItemInput.parse({ ...item, sources }).sources, sources);
  assert.equal(sourceTicket.safeParse(item).success, false);
  assert.equal(executableTicket.safeParse({ approvedAgentTicket: ref }).success, false);
});

test("inferred input cannot supply a trusted status", () => {
  const inference = {
    schemaVersion: 0,
    ref,
    subject: ref,
    truthDomain: "intent",
    scope: ["local"],
    provenance: [{ snapshot: ref, locator: "#source" }],
    statement: "Possible requirement",
  };
  assert.equal(inferredClaimInput.safeParse(inference).success, true);
  assert.equal(inferredClaimInput.safeParse({ ...inference, epistemicStatus: "confirmed" }).success, false);
});

test("transport schema shapes derive from the same versioned inputs", () => {
  const input = z.toJSONSchema(workItemInput, { io: "input" });
  assert.deepEqual(input.required, ["title", "description"]);
  assert.equal(input.additionalProperties, false);
  assert.equal(pagination.parse({}).limit, 25);
  assert.equal(pagination.safeParse({ limit: 101 }).success, false);
  assert.equal(
    errorEnvelope.safeParse({
      code: "other",
      message: "Error",
      correlationId: "req-1",
    }).success,
    false,
  );
  const event = {
    schemaVersion: 0,
    id: "event-1",
    type: "work-item.created",
    correlationId: "req-1",
    occurredAt: "2026-12-14T12:00:00+07:00",
    subject: ref,
    payload: {},
  };
  assert.deepEqual(eventEnvelope.parse(event), event);
  assert.equal(eventEnvelope.safeParse({ ...event, schemaVersion: 1 }).success, false);
});

test("context keeps missing requirements separate from historical and refuting evidence", () => {
  const claim = { ...ref, id: "retention-claim", revision: 2 };
  const previous = { ...claim, revision: 1, contentHash: "b".repeat(64) };
  const provenance = { snapshot: ref, locator: "#retention" };
  const refutation = evidence.parse({
    schemaVersion: 0,
    ref: { ...ref, id: "retention-evidence" },
    claim,
    relation: "refutes",
    provenance,
    observedAt: "2026-12-14T12:00:00Z",
    freshness: "current",
  });
  const bundle = {
    schemaVersion: 0,
    ref: { ...ref, id: "retention-context" },
    workItem: ref,
    mandatory: [],
    relevant: [],
    historical: [{ ref: previous, citations: [provenance], relationshipPath: [] }],
    potentialConflicts: [
      {
        ref: claim,
        citations: [provenance],
        relationshipPath: [],
        conflict: {
          kind: "claim_refuted_by_evidence",
          severity: "blocking",
          status: "detected",
          claim,
          evidence: refutation.ref,
        },
      },
    ],
    missing: ["Approved retention requirement"],
  };
  assert.deepEqual(contextBundle.parse(bundle), bundle);
  assert.equal(evidence.safeParse({ ...refutation, claim: { id: claim.id } }).success, false);
  assert.equal(
    contextBundle.safeParse({
      ...bundle,
      mandatory: [{ ...bundle.historical[0], citations: [] }],
    }).success,
    false,
  );
});

test("workflow validation pins normalized content independently of object key order", () => {
  const ordered = structuredClone(fixture);
  ordered.steps[0].inputs = { z: [2, 1], a: "same" };
  const reordered = structuredClone(ordered);
  reordered.steps[0].inputs = { a: "same", z: [2, 1] };
  assert.deepEqual(validateWorkflow(ordered), validateWorkflow(reordered));
  reordered.steps[0].inputs.z.reverse();
  assert.notDeepEqual(validateWorkflow(ordered), validateWorkflow(reordered));
  assert.ok(workflowValidationSchemas().input.required?.includes("schemaVersion"));
});

test("OpenAPI and MCP validation inputs use the same workflow schema", () => {
  const { openapi, mcpTool } = workflowValidationInterfaces();
  const { input, failure } = workflowValidationSchemas();
  const operation = openapi.paths[`/api${workflowValidationPath}`].post;
  assert.deepEqual(operation.requestBody.content["application/json"].schema, input);
  assert.deepEqual(mcpTool.inputSchema, input);
  assert.deepEqual(operation.responses[400].content["application/json"].schema, failure);
});
