import { fail } from "../../../cli/errors.mjs";
import { PolicyDenial } from "./policy-denial.mjs";

export const MANAGED_WORKFLOW_VERSION = 1;

const definitions = new Map([
  [
    1,
    {
      transitions: {
        start: { ready: "implementing", implementing: "implementing" },
        verified: {
          implementing: "verified",
          verified: "verified",
          "awaiting-review": "verified",
          reviewed: "verified",
        },
        failed: {
          implementing: "implementing",
          verified: "implementing",
          "awaiting-review": "implementing",
          reviewed: "implementing",
        },
        requested: { verified: "awaiting-review" },
        changes_requested: { "awaiting-review": "implementing" },
        confirmed: { "awaiting-review": "reviewed" },
      },
      nextActions: {
        implementation: {
          ready: "start-implementation",
          implementing: "implement",
          verified: "await-review-request",
          "awaiting-review": "await-human-review",
          reviewed: "review-confirmed",
        },
        review: {
          ready: "await-implementation",
          implementing: "verify",
          verified: "request-review",
          "awaiting-review": "await-human-review",
          reviewed: "review-confirmed",
        },
      },
      contextByAction: {
        "start-implementation": ["task", "knowledge", "capability"],
        implement: ["task", "knowledge", "source", "capability"],
        "run-tdd": ["task", "source", "capability"],
        verify: ["task", "source", "capability"],
        "request-review": ["task", "knowledge"],
        "await-implementation": [],
        "await-review-request": [],
        "await-human-review": [],
        "review-confirmed": [],
      },
    },
  ],
]);

function definition(execution) {
  const workflow = definitions.get(execution.workflow_version);
  if (!workflow) fail(`Unsupported managed workflow version: ${execution.workflow_version}`);
  return workflow;
}

export function executionTransition(execution, event) {
  const { transitions } = definition(execution);
  const stages = Object.hasOwn(transitions, event) ? transitions[event] : null;
  if (!stages || !Object.hasOwn(stages, execution.stage)) {
    throw new PolicyDenial("stage-not-permitted", `Execution stage ${execution.stage} does not permit ${event}`);
  }
  return stages[execution.stage];
}

export function nextWorkflowAction(execution, role) {
  return definition(execution).nextActions[role][execution.stage];
}

export function workflowContextCategories(execution, action) {
  const { contextByAction } = definition(execution);
  if (!Object.hasOwn(contextByAction, action)) fail(`No managed context selection for action: ${action}`);
  return new Set(contextByAction[action]);
}
