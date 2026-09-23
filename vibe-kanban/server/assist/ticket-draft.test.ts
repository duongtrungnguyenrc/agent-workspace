import assert from "node:assert/strict";
import test from "node:test";
import { ticketDraft } from "./features.ts";

const context = {
  types: ["group", "feature", "task"],
  kinds: ["feature", "bugfix", "refactor", "chore", "docs", "test"],
};

test("the request and the shapes it may answer with are both in the prompt", () => {
  const prompt = ticketDraft.prompt("the CSV export times out", context);
  assert.match(prompt, /the CSV export times out/);
  assert.match(prompt, /group, feature, task/);
  assert.match(prompt, /bugfix/);
  // The specification has a fixed shape, so the form gets the same sections every time.
  assert.match(prompt, /Context, Requirements, Acceptance Criteria/);
});

test("a drafted task keeps its checklist and its kind", () => {
  const draft = ticketDraft.shape(
    {
      title: "Stream the CSV export",
      type: "task",
      kind: "bugfix",
      raw_requirement: "export times out",
      specification: "## Context\n…",
      execution_plan: "- [ ] stream the rows",
    },
    context,
  );
  assert.equal(draft?.type, "task");
  assert.equal(draft?.kind, "bugfix");
  assert.equal(draft?.execution_plan, "- [ ] stream the rows");
});

test("a kind or a checklist that belongs to nothing is dropped", () => {
  const draft = ticketDraft.shape(
    {
      title: "Reporting",
      type: "group",
      kind: "bugfix",
      execution_plan: "- [ ] a group cannot run a checklist",
    },
    context,
  );
  // Only a task carries either, and a group given them would show boxes it cannot use.
  assert.equal(draft?.kind, "");
  assert.equal(draft?.execution_plan, "");
});

test("a type or kind the workspace does not have is not taken on trust", () => {
  const draft = ticketDraft.shape(
    { title: "Something", type: "epic", kind: "invented" },
    context,
  );
  assert.equal(draft?.type, "task");
  assert.equal(draft?.kind, "");
});

test("an answer with no title is no draft at all", () => {
  assert.equal(ticketDraft.shape({ type: "task" }, context), null);
  assert.equal(ticketDraft.shape({ title: "   " }, context), null);
  assert.equal(ticketDraft.shape(null, context), null);
  assert.equal(ticketDraft.shape("not an object", context), null);
});

test("a model that will not stop writing is cut off rather than filling the form with a novel", () => {
  const draft = ticketDraft.shape(
    {
      title: "x".repeat(500),
      type: "task",
      specification: "y".repeat(50_000),
    },
    context,
  );
  assert.equal(draft?.title.length, 200);
  assert.equal(draft?.specification.length, 20_000);
});
