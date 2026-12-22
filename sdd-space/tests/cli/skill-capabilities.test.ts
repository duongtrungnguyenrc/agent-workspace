import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { resolveSkillCapability } from "../../workspace/skill-capabilities.mjs";

const skill = (name: string, capabilities: string[], source_types: string[] = []) => ({
  name,
  capabilities,
  source_types,
  path: `.agents/skills/${name}`,
  description: name,
});

test("selects providers by explicit choice, scoped binding, and compatible source type", (t) => {
  const workspace = mkdtempSync(join(tmpdir(), "sdd-capabilities-"));
  t.after(() => rmSync(workspace, { recursive: true, force: true }));
  mkdirSync(join(workspace, "source", "billing"), { recursive: true });
  mkdirSync(join(workspace, "source", "storefront"), { recursive: true });
  writeFileSync(
    join(workspace, "PROJECTS.md"),
    `# Projects

\`\`\`yaml
capability-bindings:
  requirement-source:
    tracker: tracker-source
    queue: queue-source
\`\`\`
`,
  );
  writeFileSync(
    join(workspace, "source", "billing", "PROJECTS.md"),
    `\`\`\`yaml
capability-bindings:
  requirement-source:
    tracker: billing-tracker
\`\`\`
`,
  );

  const providers = [
    skill("tracker-source", ["requirement-source"], ["tracker"]),
    skill("billing-tracker", ["requirement-source"], ["tracker"]),
    skill("queue-source", ["requirement-source"], ["queue"]),
    skill("task-understanding", []),
  ];
  const resolve = (options = {}) =>
    resolveSkillCapability(providers, workspace, {
      capability: "requirement-source",
      source_type: "tracker",
      project: "source/billing",
      ...options,
    });
  assert.equal(resolve().selected?.name, "billing-tracker");
  assert.equal(resolve({ project: "source/storefront" }).selected?.name, "tracker-source");
  assert.equal(resolve({ source_type: "queue" }).selected?.name, "queue-source");
  assert.equal(resolve({ provider: "tracker-source" }).reason, "explicit-provider");
  assert.equal(resolve({ provider: "queue-source" }).status, "unavailable");
  assert.equal(resolve({ source_type: "backlog" }).reason, "no-compatible-provider");
  assert.equal(resolve({ source_type: "" }).status, "ambiguous");
  assert.equal(resolve({ source_type: "" }).reason, "source-type-required");
  const oneInstalled = resolveSkillCapability([providers[0]], workspace, {
    capability: "requirement-source",
    project: "source/billing",
  });
  assert.equal(oneInstalled.status, "ambiguous");
  assert.equal(oneInstalled.reason, "source-type-required");
  writeFileSync(
    join(workspace, "source", "storefront", "PROJECTS.md"),
    "```yaml\ncapability-bindings:\n  requirement-source: queue-source\n```\n",
  );
  assert.equal(resolve({ source_type: "", project: "source/storefront" }).selected?.name, "queue-source");
  assert.equal(resolve({ project: "source/storefront" }).status, "unavailable");
  assert.equal(resolve({ capability: "project-memory" }).status, "unavailable");
  assert.equal(resolve().readiness, "unchecked");
  assert.throws(() => resolve({ project: ".." }), /inside the workspace/);
});

test("distinguishes absent providers, ambiguity and invalid project bindings", (t) => {
  const workspace = mkdtempSync(join(tmpdir(), "sdd-capabilities-"));
  t.after(() => rmSync(workspace, { recursive: true, force: true }));
  const options = { capability: "code-exploration" };
  const first = skill("graph-first", ["code-exploration"]);
  const second = skill("graph-second", ["code-exploration"]);
  assert.equal(resolveSkillCapability([first], workspace, options).reason, "sole-candidate");
  assert.equal(resolveSkillCapability([first, second], workspace, options).status, "ambiguous");
  assert.equal(
    resolveSkillCapability([first, second], workspace, { ...options, provider: "graph-second" }).selected?.name,
    "graph-second",
  );
  writeFileSync(
    join(workspace, "PROJECTS.md"),
    "```yaml\ncapability-bindings:\n  code-exploration: unavailable-provider\n```\n",
  );
  const missing = resolveSkillCapability([first], workspace, options);
  assert.equal(missing.status, "unavailable");
  assert.equal(missing.requested_provider, "unavailable-provider");
  writeFileSync(join(workspace, "PROJECTS.md"), "```yaml\ncapability-bindings:\n  code-exploration: []\n```\n");
  assert.throws(() => resolveSkillCapability([first], workspace, options), /Invalid binding/);
});
