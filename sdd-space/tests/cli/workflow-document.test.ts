import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import {
  normalizeWorkflow,
  parseWorkflowDocument,
  renderWorkflowDocument,
  workflowVersion,
} from "../../cli/workflow-document.mjs";

test("workflow editing preserves both task workflow versions on round trip", () => {
  for (const name of ["task-planning", "task-implementation"]) {
    const source = readFileSync(new URL(`../../../.agents/workflows/${name}.md`, import.meta.url), "utf8");
    const original = normalizeWorkflow(parseWorkflowDocument(source, name), name);
    const roundTrip = normalizeWorkflow(parseWorkflowDocument(renderWorkflowDocument(original), name), name);
    assert.equal(workflowVersion(roundTrip), workflowVersion(original), name);
  }
});

test("capabilities coexist with literal skills and affect the workflow version", () => {
  const name = "capability-workflow";
  const legacy = normalizeWorkflow(
    { name, nodes: [{ key: "intake", title: "Intake", skills: ["analyze-evidence"] }] },
    name,
  );
  const workflow = normalizeWorkflow(
    { ...legacy, nodes: [{ ...legacy.nodes[0], capabilities: ["requirement-source"] }] },
    name,
  );
  const roundTrip = normalizeWorkflow(parseWorkflowDocument(renderWorkflowDocument(workflow), name), name);
  assert.deepEqual(roundTrip.nodes[0].capabilities, ["requirement-source"]);
  assert.deepEqual(roundTrip.nodes[0].skills, ["analyze-evidence"]);
  assert.notEqual(workflowVersion(workflow), workflowVersion(legacy));
  assert.equal(workflowVersion(roundTrip), workflowVersion(workflow));
  assert.throws(
    () => normalizeWorkflow({ ...legacy, nodes: [{ ...legacy.nodes[0], capabilities: ["../../notion"] }] }, name),
    /invalid capability/,
  );
});

test("implementation establishes a TDD baseline before entering the implementation loop", () => {
  const name = "task-implementation";
  const source = readFileSync(new URL(`../../../.agents/workflows/${name}.md`, import.meta.url), "utf8");
  const { nodes } = normalizeWorkflow(parseWorkflowDocument(source, name), name);
  assert.equal(nodes.find(({ key }) => key === "checkout")?.next, "test_baseline");
  assert.equal(nodes.find(({ key }) => key === "test_baseline")?.next, "implement");
  assert.equal(nodes.find(({ key }) => key === "verify")?.next, "local_review");
});
