import assert from "node:assert/strict";
import test from "node:test";
import type { WorkflowInput } from "../../../../ui/src/types/workspace.ts";

const workflow = (name: string): WorkflowInput =>
  ({
    name,
    title: name,
    description: "",
    intro: "",
    default: false,
    settings: { base_branch: "", implementation_scope: "" },
    start: "start",
    nodes: [],
  }) satisfies WorkflowInput;

test("only treats edits to the selected workflow as blocking that workflow load", async () => {
  const pageModel = await import("../../../../ui/src/components/workflow-page-model.ts").catch(() => ({}));
  const isDirtyForWorkflow = Reflect.get(pageModel, "isDirtyForWorkflow");
  assert.equal(typeof isDirtyForWorkflow, "function");

  const baseline = workflow("first");
  const edited = { ...baseline, description: "Unsaved edit" };

  assert.equal(Reflect.apply(isDirtyForWorkflow, undefined, ["first", edited, baseline]), true);
  assert.equal(Reflect.apply(isDirtyForWorkflow, undefined, ["second", edited, baseline]), false);
});
