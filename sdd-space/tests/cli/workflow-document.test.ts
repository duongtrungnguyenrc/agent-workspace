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
});

test("task workflows read branch and source scope from workspace configuration", () => {
  const planning = readFileSync(new URL("../../../.agents/workflows/task-planning.md", import.meta.url), "utf8");
  const implementation = readFileSync(
    new URL("../../../.agents/workflows/task-implementation.md", import.meta.url),
    "utf8",
  );
  const { nodes, settings } = normalizeWorkflow(
    parseWorkflowDocument(implementation, "task-implementation"),
    "task-implementation",
  );
  assert.match(planning, /workspace_config_get\(\{\}\)/);
  assert.match(implementation, /workspace_config_get\(\{\}\)/);
  assert.equal(settings.base_branch, "");
  assert.equal(settings.implementation_scope, "");
  assert.match(nodes.find(({ key }) => key === "checkout")?.instructions ?? "", /config\.baseBranch/);
});

test("implementation loops through agent worktree review and verification before local user review", () => {
  const name = "task-implementation";
  const source = readFileSync(new URL(`../../../.agents/workflows/${name}.md`, import.meta.url), "utf8");
  const { nodes } = normalizeWorkflow(parseWorkflowDocument(source, name), name);
  const stage = (key: string) => nodes.find((node) => node.key === key);
  assert.equal(stage("verify")?.next, "agent_review");
  assert.ok(stage("agent_review")?.skills.includes("review-worktree"));
  assert.equal(stage("agent_review")?.next, "agent_review_result");
  assert.deepEqual(
    stage("agent_review_result")?.branches.map(({ next }) => next),
    ["agent_fix", "clarify", "local_review"],
  );
  assert.equal(stage("agent_fix")?.next, "verify");
  assert.equal(stage("local_review")?.gate, "local_review");
  assert.equal(stage("local_review")?.next, "reviewed");
  assert.deepEqual(
    stage("reviewed")?.branches.map(({ next }) => next),
    ["commit", "implement"],
  );
});

test("PV-10: planning and implementation workflows instruct agents to inspect plan history and record revision reasons", () => {
  const planning = readFileSync(new URL("../../../.agents/workflows/task-planning.md", import.meta.url), "utf8");
  const implementation = readFileSync(
    new URL("../../../.agents/workflows/task-implementation.md", import.meta.url),
    "utf8",
  );
  for (const [name, source] of [
    ["task-planning", planning],
    ["task-implementation", implementation],
  ] as const) {
    assert.match(source, /plan_history/, `${name} must mention plan_history`);
    assert.match(source, /pending_feedback/, `${name} must mention pending_feedback`);
    assert.match(source, /revision_reason/, `${name} must mention revision_reason`);
  }
});
