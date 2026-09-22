import assert from "node:assert/strict";
import test from "node:test";
import {
  answeredCount,
  answerSummary,
  answerValue,
  composerQuestions,
  emptyDraft,
  OTHER,
  questionAnswers,
  questionsAnswered,
  toggleChoice,
} from "./agent-questions.ts";

// What the Claude runtime puts on the wire: options carry a description, and a written answer is always accepted.
const claude = composerQuestions({
  questions: [
    {
      id: "storage",
      header: "Storage",
      question: "Where should drafts live?",
      options: [
        { label: "SQLite", description: "Alongside the tickets" },
        { label: "Local storage", description: "Per browser" },
      ],
    },
  ],
});

// What Codex puts on the wire: plain strings, and it says whether a written answer is allowed.
const codex = composerQuestions({
  questions: [
    {
      id: "branch",
      header: "Branch",
      question: "Which branch?",
      options: ["main", "develop"],
      allowOther: false,
      sensitive: false,
    },
    { id: "token", question: "Paste the token", options: [], sensitive: true },
  ],
});

test("both runtimes describe a question the same way once normalised", () => {
  assert.deepEqual(claude[0].options, [
    { label: "SQLite", description: "Alongside the tickets" },
    { label: "Local storage", description: "Per browser" },
  ]);
  assert.equal(claude[0].allowOther, true);
  assert.deepEqual(codex[0].options, [
    { label: "main", description: "" },
    { label: "develop", description: "" },
  ]);
  assert.equal(codex[0].allowOther, false);
  assert.equal(codex[1].sensitive, true);
});

test("a single-answer question replaces what was picked", () => {
  let draft = toggleChoice(claude[0], emptyDraft, "SQLite");
  draft = toggleChoice(claude[0], draft, "Local storage");
  assert.deepEqual(draft.picked, ["Local storage"]);
  assert.equal(answerValue(claude[0], draft), "Local storage");
});

test("a multi-select question accumulates", () => {
  const multi = composerQuestions({
    questions: [
      {
        id: "areas",
        question: "Which areas?",
        multiSelect: true,
        options: ["ui", "server"],
      },
    ],
  })[0];
  let draft = toggleChoice(multi, emptyDraft, "ui");
  draft = toggleChoice(multi, draft, "server");
  assert.equal(answerValue(multi, draft), "ui, server");
  draft = toggleChoice(multi, draft, "ui");
  assert.equal(answerValue(multi, draft), "server");
});

test("a written answer counts, on its own or beside a choice", () => {
  assert.equal(
    answerValue(claude[0], { picked: [OTHER], other: " Postgres " }),
    "Postgres",
  );
  // A question with no options is answered by writing, no toggle needed.
  assert.equal(answerValue(codex[1], { picked: [], other: "sk-1" }), "sk-1");
  // Text typed but never chosen as "something else" is not smuggled in.
  assert.equal(
    answerValue(claude[0], { picked: ["SQLite"], other: "Postgres" }),
    "SQLite",
  );
});

test("submitting waits for every question", () => {
  const drafts = { storage: { picked: ["SQLite"], other: "" } };
  assert.equal(questionsAnswered(claude, drafts), true);
  assert.equal(questionsAnswered([...claude, ...codex], drafts), false);
  assert.deepEqual(questionAnswers(claude, drafts), { storage: "SQLite" });
});

test("the transcript records the reply, and never the secret", () => {
  assert.equal(
    answerSummary(claude, { storage: { picked: ["SQLite"], other: "" } }),
    "Storage: SQLite",
  );
  assert.equal(
    answerSummary([codex[1]], { token: { picked: [], other: "sk-1" } }),
    "Paste the token: ••••••",
  );
});

test("a long question set says how much of it is done", () => {
  const set = composerQuestions({
    questions: [
      { id: "a", question: "A?", options: ["x", "y"] },
      { id: "b", question: "B?", options: ["x", "y"] },
      { id: "c", question: "C?", options: [] },
    ],
  });
  assert.equal(answeredCount(set, {}), 0);
  assert.equal(
    answeredCount(set, {
      a: { picked: ["x"], other: "" },
      c: { picked: [], other: "written" },
    }),
    2,
  );
  // Text typed into a question whose choice was never taken does not count as answered.
  assert.equal(answeredCount(set, { a: { picked: [], other: "stray" } }), 0);
});
