import assert from "node:assert/strict";
import test from "node:test";
import { parseTicketQuestions, unansweredCount } from "./ticket-questions.ts";

// Exactly what the CLI writes: a heading per category, a list item per question, an answer as an indented blockquote.
const markdown = `## Requirement — for BA / Product Owner

- Should the export include archived rows?
  > **Answer (user):** No, only active rows.
  > Archived rows stay out of every report.
- Which separator should the file use (comma/semicolon/tab)?

## Technical — for Tech Lead / Developers

1. Where should the writer live?
   - server/report.ts
   - server/export/csv.ts
2. Do we stream the file or buffer it?
`;

test("every question is readable on its own, with the answer that belongs to it", () => {
  const groups = parseTicketQuestions(markdown);
  assert.deepEqual(
    groups.map((group) => [
      group.category,
      group.audience,
      group.questions.length,
    ]),
    [
      ["requirement", "BA / Product Owner", 2],
      ["technical", "Tech Lead / Developers", 2],
    ],
  );

  const answered = groups[0].questions[0];
  assert.equal(answered.position, 1);
  assert.equal(answered.answeredBy, "user");
  assert.equal(
    answered.answer,
    "No, only active rows.\nArchived rows stay out of every report.",
  );
  assert.equal(
    groups[0].questions[1].answer,
    "",
    "an unanswered question stays unanswered",
  );
  assert.equal(
    groups[1].questions[0].position,
    1,
    "numbering restarts per category, which is what the answer endpoint expects",
  );
  assert.equal(unansweredCount(groups), 3);
});

test("choices the question already names become something to click", () => {
  const groups = parseTicketQuestions(markdown);
  assert.deepEqual(
    groups[0].questions[1].options,
    ["comma", "semicolon", "tab"],
    "a parenthetical list",
  );
  assert.deepEqual(
    groups[1].questions[0].options,
    ["server/report.ts", "server/export/csv.ts"],
    "nested bullets",
  );
  assert.deepEqual(
    groups[1].questions[1].options,
    ["stream the file", "buffer it"],
    "an either-or question",
  );

  // Prose in brackets is not a menu, and neither is a question with nothing to choose between.
  const prose = parseTicketQuestions(
    "## Design — for Designer / UX\n\n- Where should the button sit (see the attached mock)?\n- What copy do we use?",
  );
  assert.deepEqual(
    prose[0].questions.map((question) => question.options),
    [[], []],
  );
});

test("malformed or empty input yields nothing rather than throwing", () => {
  assert.deepEqual(parseTicketQuestions(""), []);
  assert.deepEqual(parseTicketQuestions(null), []);
  assert.deepEqual(parseTicketQuestions("no headings, just prose"), []);
  assert.deepEqual(
    parseTicketQuestions(
      "## Requirement — for BA / Product Owner\n\nprose with no list",
    ),
    [],
  );
});
