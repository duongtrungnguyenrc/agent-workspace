import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createMentionCatalog } from "./mentions-catalog.ts";

function setup() {
  const root = mkdtempSync(join(tmpdir(), "vk-mentions-"));
  mkdirSync(join(root, ".agents", "skills", "documenter"), { recursive: true });
  mkdirSync(join(root, ".agents", "workflows"), { recursive: true });
  writeFileSync(
    join(root, ".agents", "skills", "documenter", "SKILL.md"),
    "# documenter\nRun the documentation workflow.",
  );
  writeFileSync(
    join(root, ".agents", "workflows", "documentation.md"),
    "start: read the notes",
  );
  writeFileSync(join(root, "README.md"), "hello");
  const deps = {
    workspaceRoot: root,
    listSkills: () => ({
      skills: [
        {
          name: "documenter",
          title: "Write docs",
          path: ".agents/skills/documenter",
        },
      ],
    }),
    getSkill: (name: string) => ({
      content: `# ${name}\nRun the documentation workflow.`,
    }),
    listWorkflows: () => ({
      workflows: [
        {
          name: "documentation",
          title: "Document it",
          path: ".agents/workflows/documentation.md",
        },
      ],
    }),
    listTickets: () => [
      { id: 7, title: "Write the guide", type: "task", status: "open" },
    ],
  };
  return {
    root,
    catalog: createMentionCatalog(deps, { db: {}, workspaceRoot: root }),
    close: () => rmSync(root, { recursive: true, force: true }),
  };
}

test("a tagged workflow hands over the document the agent is told to follow", () => {
  const { catalog, close } = setup();
  try {
    assert.equal(
      catalog.workflow?.("documentation")?.content,
      "start: read the notes",
    );
    assert.match(
      String(catalog.skill?.("documenter")?.content),
      /documentation workflow/,
    );
    assert.equal(catalog.skill?.("nothing-here"), null);
    assert.equal(catalog.workflow?.("nothing-here"), null);
  } finally {
    close();
  }
});

test("tickets answer by number and are otherwise absent", () => {
  const { catalog, close } = setup();
  try {
    assert.equal(catalog.ticket?.(7)?.title, "Write the guide");
    assert.equal(catalog.ticket?.(8), null);
  } finally {
    close();
  }
});

test("a tag cannot climb out of the workspace it was written in", () => {
  const { catalog, close } = setup();
  try {
    assert.equal(catalog.fileExists?.("README.md"), true);
    assert.equal(catalog.fileExists?.("../../etc/passwd"), false);
    assert.equal(catalog.fileExists?.("/etc/passwd"), false);
  } finally {
    close();
  }
});
