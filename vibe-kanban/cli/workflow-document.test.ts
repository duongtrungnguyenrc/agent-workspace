import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import {
  normalizeWorkflow,
  parseWorkflowDocument,
  renderWorkflowDocument,
  workflowVersion,
} from "./workflow-document.mjs";

test("workflow editing preserves both task workflow versions on round trip", () => {
  for (const name of ["task-planning", "task-implementation"]) {
    const source = readFileSync(new URL(`../../.agents/workflows/${name}.md`, import.meta.url), "utf8");
    const original = normalizeWorkflow(parseWorkflowDocument(source, name), name);
    const roundTrip = normalizeWorkflow(parseWorkflowDocument(renderWorkflowDocument(original), name), name);
    assert.equal(workflowVersion(roundTrip), workflowVersion(original), name);
  }
});
