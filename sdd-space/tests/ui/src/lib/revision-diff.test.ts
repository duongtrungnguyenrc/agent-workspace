import assert from "node:assert/strict";
import test from "node:test";
import * as history from "../../../../ui/src/lib/plan-history.ts";

test("revision history compares each document with its preceding revision on the same ticket", () => {
  assert.equal(typeof history.buildRevisionComparisons, "function", "revision comparison is available");
  const row = (id: number, ticket_id: number, kind: string, content: string) => ({
    id,
    ticket_id,
    kind,
    content,
    created_at: "2026-12-27",
  });
  const revisions = [
    row(5, 1, "specification", "second"),
    row(1, 1, "specification", "first"),
    row(2, 1, "execution_plan", "plan"),
    row(4, 2, "specification", "other ticket"),
  ];
  const comparisons = history.buildRevisionComparisons(revisions);
  assert.deepEqual(
    comparisons.map(({ revision, previous, latest }) => [revision.id, previous?.id ?? null, latest]),
    [
      [5, 1, true],
      [4, null, true],
      [2, null, true],
      [1, null, false],
    ],
  );
});

test("unified diff preserves whitespace and line numbers across additions and removals", () => {
  assert.equal(typeof history.buildRevisionDiff, "function", "unified revision diff is available");
  const diff = history.buildRevisionDiff("title\n  old\n\ntail", "title\n new\n\ntail\nadded");
  assert.deepEqual(
    diff.flatMap((hunk) => hunk.map(({ kind, text, oldLine, newLine }) => [kind, text, oldLine, newLine])),
    [
      ["context", "title", 1, 1],
      ["removed", "  old", 2, null],
      ["added", " new", null, 2],
      ["context", "", 3, 3],
      ["removed", "tail", 4, null],
      ["added", "tail", null, 4],
      ["added", "added", null, 5],
    ],
  );
});

test("unified diff handles initial and identical revisions and omits distant context", () => {
  const diff = history.buildRevisionDiff;
  assert.deepEqual(
    diff("", "\n")[0]?.map(({ kind, text }) => [kind, text]),
    [["added", ""]],
  );
  assert.deepEqual(diff("same\n", "same\n"), []);
  assert.deepEqual(
    diff("same", "same\n")[0]?.map(({ kind }) => kind),
    ["removed", "added"],
  );
  const middle = Array.from({ length: 12 }, (_, index) => String(index)).join("\n");
  assert.deepEqual(
    diff(`old\n${middle}\nlast`, `new\n${middle}\nend`).map((hunk) => hunk.length),
    [5, 5],
  );
});
