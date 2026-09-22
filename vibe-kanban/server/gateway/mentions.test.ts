import assert from "node:assert/strict";
import test from "node:test";
import {
  expandMentions,
  mentionKindsFor,
  scanMentions,
  searchMentions,
  splitMentionBody,
} from "./mentions.ts";

const sources = {
  files: (query: string) =>
    ["ui/src/App.tsx", "server/api.ts", "docs/app-notes.md"].filter((path) =>
      path.toLowerCase().includes(query.toLowerCase()),
    ),
  fileExists: (path: string) =>
    ["ui/src/App.tsx", "server/api.ts"].includes(path),
  skills: () => [
    {
      name: "documenter",
      title: "Write product docs",
      path: ".agents/skills/documenter",
    },
    {
      name: "task-implementer",
      title: "Implement a task",
      path: ".agents/skills/task-implementer",
    },
  ],
  skill: (name: string) =>
    name === "documenter"
      ? {
          name,
          title: "Write product docs",
          path: ".agents/skills/documenter/SKILL.md",
          content: "Run the documentation workflow.",
        }
      : null,
  workflows: () => [
    {
      name: "task-planning",
      title: "Plan a task",
      path: ".agents/workflows/task-planning.md",
    },
  ],
  workflow: (name: string) =>
    name === "task-planning"
      ? {
          name,
          title: "Plan a task",
          path: ".agents/workflows/task-planning.md",
          content: "start: read the ticket",
        }
      : null,
  tickets: () => [{ id: 42, title: "Add login", type: "task", status: "open" }],
  ticket: (id: number) =>
    id === 42
      ? {
          id,
          title: "Add login",
          type: "task",
          status: "open",
          specification: "A person signs in.",
        }
      : null,
};

test("a trigger decides what can be named", () => {
  assert.deepEqual(mentionKindsFor("@"), ["file"]);
  assert.deepEqual(mentionKindsFor("/"), [
    "skill",
    "workflow",
    "ticket",
    "file",
  ]);
  // A ticket number is the hardest thing to pick out of a list of file paths, so it has a character to itself.
  assert.deepEqual(mentionKindsFor("$"), ["ticket"]);
  assert.deepEqual(mentionKindsFor("#"), []);
});

test("a qualified term narrows to one kind", () => {
  assert.deepEqual(splitMentionBody("skill:documenter"), {
    kind: "skill",
    id: "documenter",
  });
  assert.deepEqual(splitMentionBody("documenter"), {
    kind: null,
    id: "documenter",
  });
  // A path keeps its colon-free shape, and a Windows-looking drive letter is not a kind.
  assert.deepEqual(splitMentionBody("ui/src/App.tsx"), {
    kind: null,
    id: "ui/src/App.tsx",
  });
});

test("the picker ranks names before paths and offers every kind", () => {
  const found = searchMentions(sources, { trigger: "/", query: "task" });
  assert.equal(found[0].kind, "skill");
  assert.equal(found[0].insert, "skill:task-implementer");
  assert.ok(found.some((item) => item.kind === "workflow"));

  const files = searchMentions(sources, { trigger: "@", query: "app" });
  assert.ok(files.every((item) => item.kind === "file"));
  // `@` keeps writing the bare path it always wrote.
  assert.equal(files[0].insert, "ui/src/App.tsx");
});

test("a qualified query only offers that kind", () => {
  const found = searchMentions(sources, {
    trigger: "/",
    query: "workflow:task",
  });
  assert.deepEqual(
    found.map((item) => item.kind),
    ["workflow"],
  );
});

test("the ticket trigger offers tickets and nothing else", () => {
  // Names that would match a skill, a workflow and a file under `/` reach none of them here.
  for (const query of ["", "task", "documenter", "ui/src"]) {
    const found = searchMentions(sources, { trigger: "$", query });
    assert.ok(
      found.every((item) => item.kind === "ticket"),
      `"${query}" offered something that is not a ticket`,
    );
  }
  // Even asked for by name, another kind is not something this trigger reaches.
  assert.deepEqual(
    searchMentions(sources, { trigger: "$", query: "skill:documenter" }),
    [],
  );
});

test("a ticket answers to its number", () => {
  const found = searchMentions(sources, { trigger: "$", query: "vk-42" });
  assert.equal(found[0].kind, "ticket");
  assert.equal(found[0].insert, "ticket:42");
});

test("only tags that name something real are tags", () => {
  const found = scanMentions(
    "look at @ui/src/App.tsx and /skill:documenter, email me@example.com for $HOME",
    sources,
  );
  assert.deepEqual(
    found.map((item) => `${item.kind}:${item.id}`),
    ["file:ui/src/App.tsx", "skill:documenter"],
  );
});

test("a tagged skill, workflow and ticket travel with the message", () => {
  const { prompt, resolved } = expandMentions(
    "follow /skill:documenter and /workflow:task-planning for $ticket:42, touching @server/api.ts",
    sources,
  );
  assert.ok(prompt.startsWith("follow /skill:documenter"));
  assert.ok(prompt.includes("Run the documentation workflow."));
  assert.ok(prompt.includes("start: read the ticket"));
  assert.ok(prompt.includes("VK-42 — Add login"));
  assert.ok(prompt.includes("A person signs in."));
  // A file is listed rather than pasted: the agent has file tools.
  assert.ok(prompt.includes("- server/api.ts"));
  assert.equal(resolved.length, 4);
});

test("a message with nothing tagged is left exactly as written", () => {
  const text = "ship it before 5/6 and charge $20";
  assert.deepEqual(expandMentions(text, sources), {
    prompt: text,
    resolved: [],
  });
});

test("the same thing tagged twice is carried once", () => {
  const { resolved } = expandMentions(
    "/skill:documenter then /skill:documenter again",
    sources,
  );
  assert.equal(resolved.length, 1);
});

test("a prefix on its own already narrows the picker, before anything is typed after it", () => {
  const found = searchMentions(sources, { trigger: "$", query: "ticket:" });
  assert.deepEqual(
    found.map((item) => item.kind),
    ["ticket"],
  );
  assert.deepEqual(splitMentionBody("ticket:"), { kind: "ticket", id: "" });
});

test("a word that is also a directory name does not bury the files actually called that", () => {
  // What the file source returns, already ranked the way a file picker ranks: names first, paths last.
  const ranked = [
    "AGENTS.md",
    "ui/src/components/AgentComposer.tsx",
    "ui/src/components/AgentConsole.tsx",
    ".agents/skills/clarifier/SKILL.md",
    ".agents/workflows/clarification.md",
  ];
  const found = searchMentions(
    { files: () => ranked },
    { trigger: "@", query: "agent" },
  );
  // Ranking again on the whole path used to put every file under `.agents/` above AgentComposer.tsx.
  assert.deepEqual(
    found.map((item) => item.id),
    ranked,
  );
});

test("the named things come first, and each kind stays together", () => {
  // "a" matches something of every kind in the fixture, which is what makes the ordering visible.
  const found = searchMentions(sources, { trigger: "/", query: "a" });
  const kinds = found.map((item) => item.kind);
  assert.deepEqual(
    [...new Set(kinds)],
    ["skill", "workflow", "ticket", "file"],
  );
  assert.deepEqual(
    kinds,
    [...kinds].sort(
      (a, b) =>
        ["skill", "workflow", "ticket", "file"].indexOf(a) -
        ["skill", "workflow", "ticket", "file"].indexOf(b),
    ),
  );
});

test("a file at the root does not have its name printed twice", () => {
  const [root] = searchMentions(
    { files: () => ["README.md"] },
    { trigger: "@", query: "readme" },
  );
  assert.equal(root.label, "README.md");
  assert.equal(root.hint, "");
  const [nested] = searchMentions(
    { files: () => ["docs/README.md"] },
    { trigger: "@", query: "readme" },
  );
  assert.equal(nested.label, "README.md");
  assert.equal(nested.hint, "docs/README.md");
});

test("a ticket tagged with $ is carried like any other", () => {
  const { prompt, resolved } = expandMentions(
    "have a look at $ticket:42 before starting",
    sources,
  );
  assert.deepEqual(
    resolved.map((item) => `${item.kind}:${item.id}`),
    ["ticket:42"],
  );
  assert.ok(prompt.includes("VK-42 — Add login"));
  assert.ok(prompt.includes("A person signs in."));
});

test("$ written before something that is not a ticket stays ordinary text", () => {
  // `$skill:documenter` resolves to nothing, so it is left exactly as typed rather than quietly becoming a skill.
  const { prompt, resolved } = expandMentions(
    "pay $20 and read $skill:documenter",
    sources,
  );
  assert.deepEqual(resolved, []);
  assert.equal(prompt, "pay $20 and read $skill:documenter");
});

test("a bare number after $ is the ticket it looks like", () => {
  const found = searchMentions(sources, { trigger: "$", query: "42" });
  assert.equal(found[0].insert, "ticket:42");
  const { resolved } = expandMentions("blocked by $42", sources);
  assert.deepEqual(
    resolved.map((item) => `${item.kind}:${item.id}`),
    ["ticket:42"],
  );
});
