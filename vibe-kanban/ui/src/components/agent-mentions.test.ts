import assert from "node:assert/strict";
import test from "node:test";
import {
  activeMention,
  applyMention,
  groupMentions,
  mentionHint,
  type MentionItem,
} from "./agent-mentions.ts";

const skill: MentionItem = {
  kind: "skill",
  id: "documenter",
  label: "documenter",
  hint: "Write product docs",
  insert: "skill:documenter",
};
const file: MentionItem = {
  kind: "file",
  id: "ui/src/App.tsx",
  label: "App.tsx",
  hint: "ui/src/App.tsx",
  insert: "ui/src/App.tsx",
};

test("the picker opens on a trigger that starts a word", () => {
  assert.deepEqual(activeMention("use /doc", 8), {
    trigger: "/",
    term: "doc",
    start: 4,
  });
  assert.deepEqual(activeMention("$", 1), { trigger: "$", term: "", start: 0 });
  assert.deepEqual(activeMention("@ui/src", 7), {
    trigger: "@",
    term: "ui/src",
    start: 0,
  });
});

test("the picker stays shut inside ordinary text", () => {
  // A path, a price and an address are not someone reaching for the picker.
  assert.equal(activeMention("src/ui/App.tsx", 14), null);
  assert.equal(activeMention("it costs 20$", 12), null);
  assert.equal(activeMention("write me@example.com", 20), null);
  assert.equal(activeMention("/skill:documenter and more", 26), null);
});

test("the caret, not the end of the line, decides", () => {
  assert.deepEqual(activeMention("use /doc later", 8), {
    trigger: "/",
    term: "doc",
    start: 4,
  });
});

test("taking a suggestion writes a qualified tag and leaves the rest alone", () => {
  const next = applyMention(
    "use /doc later",
    8,
    activeMention("use /doc later", 8)!,
    skill,
  );
  assert.equal(next.text, "use /skill:documenter later");
  // The line already had a space there, so the caret lands after the tag rather than after a second one.
  assert.equal(next.caret, "use /skill:documenter".length);
});

test("a file taken from @ keeps the bare path", () => {
  const next = applyMention("@app", 4, activeMention("@app", 4)!, file);
  assert.equal(next.text, "@ui/src/App.tsx ");
  assert.equal(next.caret, next.text.length);
});

test("results read as sections in the order the server ranked them", () => {
  assert.deepEqual(
    groupMentions([skill, file, { ...skill, id: "other", label: "other" }]).map(
      (group) => [group.kind, group.items.length],
    ),
    [
      ["skill", 2],
      ["file", 1],
    ],
  );
});

test("the hint says what the trigger reaches", () => {
  assert.match(mentionHint("@"), /file/);
  assert.match(mentionHint("/"), /skill/);
});

test("the ticket trigger says what it opened", () => {
  assert.match(mentionHint("$"), /ticket/i);
  assert.doesNotMatch(mentionHint("$"), /skill|workflow/i);
  assert.match(mentionHint("/"), /skill/);
});
