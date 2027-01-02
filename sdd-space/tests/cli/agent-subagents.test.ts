import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { parse } from "yaml";

const cli = fileURLToPath(new URL("../../cli/sdd.mjs", import.meta.url));
const integrations = fileURLToPath(new URL("../../integrations/", import.meta.url));
const workspaceSkills = fileURLToPath(new URL("../../../.agents/skills/", import.meta.url));

test("loads distinct planner and implementer profiles from plugins", () => {
  for (const [harness, manifestPath, suffix] of [
    ["claude-code", ".claude-plugin/plugin.json", ".md"],
    ["copilot", "plugin.json", ".agent.md"],
  ]) {
    const plugin = join(integrations, harness, "runtime");
    const manifest = JSON.parse(readFileSync(join(plugin, manifestPath), "utf8"));
    assert.equal(manifest.name, "sdd-space-runtime");
    for (const role of ["sdd-planner", "sdd-tdd-worker"]) {
      const planner = role === "sdd-planner";
      const paths = [manifest.agents ?? "./agents"].flat();
      const profile = paths
        .map((path) => resolve(plugin, path.endsWith(".md") ? path : join(path, role + suffix)))
        .find(existsSync);
      assert.ok(profile, "distinct-native-roles\n" + harness + " could not find " + role);
      const [, yaml, prompt] = readFileSync(profile, "utf8").split(/^---\r?$/m);
      const metadata = parse(yaml);
      assert.equal(metadata.name, role);
      assert.ok(metadata.description);
      assert.ok(prompt.trim());
      if (harness === "claude-code") {
        assert.deepEqual(
          metadata.skills,
          (planner
            ? ["task-understanding", "spec-driven-development", "test-driven-development"]
            : ["test-driven-development"]
          ).map((name) => manifest.name + ":" + name),
        );
        assert.equal(metadata.tools.includes("Edit"), !planner);
        assert.equal(metadata.tools.includes("Bash"), !planner);
      } else {
        assert.equal(metadata["include-custom-instructions"], true);
        assert.equal(metadata["strict-tools-list"], true);
        assert.equal(metadata.tools.includes("edit"), !planner);
        assert.equal(metadata.tools.includes("execute"), !planner);
      }
    }
  }
});

test("workspace subagent setup loads two roles and preserves workspace files", (t) => {
  const cwd = mkdtempSync(join(tmpdir(), "sdd-subagents-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const database = join(cwd, "must-not-open.sqlite");

  for (const [harness, directory, filename, planner] of [
    ["codex", ".codex", "sdd_tdd_worker.toml", "sdd_planner.toml"],
    ["antigravity", ".agents", "sdd-tdd-worker.md", "sdd-planner.md"],
  ]) {
    const root = join(cwd, harness);
    const config = join(root, directory);
    const path = join(config, "agents", filename);
    const plannerPath = join(config, "agents", planner);
    const skillFiles = [
      "task-understanding/SKILL.md",
      "spec-driven-development/SKILL.md",
      "spec-driven-development/references/ticket-templates.md",
      "spec-driven-development/references/order-submission-plan.md",
      "test-driven-development/SKILL.md",
      "test-driven-development/references/native-verification.md",
    ];
    const hooks = join(config, "hooks.json");
    const run = (action: string) =>
      spawnSync(process.execPath, [cli, "agent-subagents", action, "--harness", harness], {
        cwd: root,
        env: { PATH: process.env.PATH, SDD_WORKSPACE: root, SDD_DB: database },
        encoding: "utf8",
      });
    const ok = (action: string, changed: boolean) => {
      const result = run(action);
      assert.equal(result.status, 0, "native-workspace-setup\n" + result.stderr);
      assert.deepEqual(JSON.parse(result.stdout), { path, changed });
    };

    mkdirSync(config, { recursive: true });
    writeFileSync(hooks, '{"custom":true}');
    ok("uninstall", false);
    assert.equal(existsSync(dirname(path)), false);
    ok("install", true);
    const packaged = readFileSync(path, "utf8");
    assert.ok(!packaged.includes("{{role_skills}}"));
    assert.ok(existsSync(plannerPath), "workspace-role-skills\n" + harness + " must install a separate planner");
    assert.ok(!readFileSync(plannerPath, "utf8").includes("{{role_skills}}"));
    for (const file of skillFiles) {
      assert.equal(
        readFileSync(join(root, ".agents", "skills", file), "utf8"),
        readFileSync(join(workspaceSkills, file), "utf8"),
      );
    }
    ok("install", false);

    const sibling = join(dirname(path), "custom" + (harness === "codex" ? ".toml" : ".md"));
    writeFileSync(sibling, "custom agent");
    writeFileSync(path, "modified worker");
    for (const action of ["install", "uninstall"]) {
      const result = run(action);
      assert.equal(result.status, 2);
      assert.match(result.stderr, /different subagent definition/i);
      assert.equal(readFileSync(path, "utf8"), "modified worker");
    }
    writeFileSync(path, packaged);
    ok("uninstall", true);
    ok("uninstall", false);
    assert.equal(existsSync(path), false);
    assert.equal(existsSync(plannerPath), false);
    for (const file of skillFiles) assert.ok(existsSync(join(root, ".agents", "skills", file)));
    assert.equal(readFileSync(sibling, "utf8"), "custom agent");
    assert.equal(readFileSync(hooks, "utf8"), '{"custom":true}');

    const outside = join(cwd, "outside-" + harness);
    mkdirSync(outside);
    const target = join(outside, filename);
    writeFileSync(target, packaged);
    symlinkSync(target, path, "file");
    for (const action of ["install", "uninstall"]) {
      const result = run(action);
      assert.equal(result.status, 2);
      assert.match(result.stderr, /regular subagent file/i);
    }
    rmSync(dirname(path), { recursive: true });
    symlinkSync(outside, dirname(path), "dir");
    for (const action of ["install", "uninstall"]) {
      const result = run(action);
      assert.equal(result.status, 2);
      assert.match(result.stderr, /workspace directory/i);
    }
    assert.equal(readFileSync(target, "utf8"), packaged);
  }
  assert.equal(existsSync(database), false);
});

test("workspace subagent upgrade recognizes the shipped worker and preflights both roles", (t) => {
  const cwd = mkdtempSync(join(tmpdir(), "sdd-subagents-upgrade-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  for (const [harness, directory, worker, planner] of [
    ["codex", ".codex", "sdd_tdd_worker.toml", "sdd_planner.toml"],
    ["antigravity", ".agents", "sdd-tdd-worker.md", "sdd-planner.md"],
  ]) {
    const root = join(cwd, harness);
    const agents = join(root, directory, "agents");
    const previous = readFileSync(new URL("../fixtures/subagent-profiles/" + worker, import.meta.url), "utf8");
    mkdirSync(agents, { recursive: true });
    writeFileSync(join(agents, worker), previous);
    writeFileSync(join(agents, planner), "custom planner");
    const install = () =>
      spawnSync(process.execPath, [cli, "agent-subagents", "install", "--harness", harness], {
        cwd: root,
        env: { PATH: process.env.PATH, SDD_WORKSPACE: root },
        encoding: "utf8",
      });

    const conflict = install();
    assert.equal(conflict.status, 2, "preflight-role-upgrade\n" + conflict.stderr);
    assert.ok(conflict.stderr.includes(planner));
    assert.equal(readFileSync(join(agents, worker), "utf8"), previous);
    assert.equal(readFileSync(join(agents, planner), "utf8"), "custom planner");
    rmSync(join(agents, planner));
    const upgraded = install();
    assert.equal(upgraded.status, 0, upgraded.stderr);
    assert.deepEqual(JSON.parse(upgraded.stdout), { path: join(agents, worker), changed: true });
    assert.ok(readFileSync(join(agents, worker), "utf8").includes("workflow_parallel_prepare"));
    assert.ok(existsSync(join(agents, planner)));
  }
});

const setupTargets = [
  ["codex", ".codex/hooks.json", ".codex/agents", "sdd_planner.toml", "sdd_tdd_worker.toml"],
  ["antigravity", ".agents/hooks.json", ".agents/agents", "sdd-planner.md", "sdd-tdd-worker.md"],
  ["claude-code", ".claude/settings.local.json", ".claude/agents", "sdd-planner.md", "sdd-tdd-worker.md"],
  ["copilot", ".github/hooks/sdd-space.json", ".github/agents", "sdd-planner.agent.md", "sdd-tdd-worker.agent.md"],
];

function setup(root: string, harness: string) {
  return spawnSync(process.execPath, [cli, "setup", "--harness", harness], {
    cwd: root,
    env: { PATH: process.env.PATH, SDD_WORKSPACE: root, SDD_DB: join(root, "unused.sqlite") },
    encoding: "utf8",
  });
}

test("setup resolves native role skills from canonical files", (t) => {
  const root = mkdtempSync(join(tmpdir(), "sdd-role-skills-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const skill = (name: string) => readFileSync(join(workspaceSkills, name, "SKILL.md"), "utf8");
  const planning = skill("spec-driven-development")
    .split("## Implementation planning")[1]
    .split("## Handoff")[0]
    .trim();
  const [design, execution] = skill("test-driven-development")
    .split("## Design verification")[1]
    .split("## Execute the approved cycle");
  for (const [harness, , agents, planner, worker] of setupTargets) {
    const cwd = join(root, harness);
    mkdirSync(join(cwd, agents), { recursive: true });
    for (const name of [planner, worker]) {
      const filename = harness === "codex" && name === worker ? worker : "shipped-" + harness + "-" + name;
      const fixture = new URL("../fixtures/subagent-profiles/" + filename, import.meta.url);
      const old = readFileSync(fixture, "utf8");
      writeFileSync(
        join(cwd, agents, name),
        harness === "claude-code"
          ? old.replaceAll("sdd-space-runtime:", "").replaceAll("${CLAUDE_PLUGIN_ROOT}/skills/", ".claude/skills/")
          : old,
      );
    }
    const result = setup(cwd, harness);
    assert.equal(result.status, 0, result.stderr);
    const plan = readFileSync(join(cwd, agents, planner), "utf8");
    const implement = readFileSync(join(cwd, agents, worker), "utf8");
    if (harness === "codex" || harness === "copilot") {
      assert.ok(!plan.includes(planning), "role-skill-reference");
      assert.ok(!plan.includes(design.trim()));
      assert.ok(!implement.includes(execution.split("Use [native verification]")[0].trim()));
      for (const [profile, expected] of [
        [plan, ["task-understanding", "spec-driven-development", "test-driven-development"]],
        [implement, ["test-driven-development"]],
      ] as const) {
        const prefix = harness === "codex" ? "$" : "/";
        const registered = [...profile.matchAll(/^\s*- ([$/])([\w-]+)\b/gm)];
        assert.deepEqual(
          registered.map(([, marker, name]) => marker + name),
          expected.map((name) => prefix + name),
        );
        for (const name of expected) {
          assert.equal(readFileSync(join(cwd, ".agents/skills", name, "SKILL.md"), "utf8"), skill(name));
        }
        assert.ok(!profile.includes("{{role_skills}}"));
        if (harness === "codex") assert.doesNotMatch(profile, /include_instructions\s*=\s*false/);
      }
    } else {
      const prefix = harness === "antigravity" ? "//.agents/skills/" : "";
      assert.deepEqual(
        parse(plan.split(/^---$/m)[1]).skills,
        ["task-understanding", "spec-driven-development", "test-driven-development"].map((name) => prefix + name),
      );
      assert.deepEqual(parse(implement.split(/^---$/m)[1]).skills, [prefix + "test-driven-development"]);
    }
    assert.ok(implement.includes("workflow_parallel_prepare"));
    assert.ok(!implement.includes("workflow_plan_validate"));
    assert.equal(JSON.parse(setup(cwd, harness).stdout).changed, false);
  }
});

test("setup registers hooks and both roles in one command for each harness", (t) => {
  const root = mkdtempSync(join(tmpdir(), "sdd-setup-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const [harness, hooks, agents, planner, worker] of setupTargets) {
    const cwd = join(root, harness);
    const path = join(cwd, hooks);
    mkdirSync(dirname(path), { recursive: true });
    const original = harness === "copilot" ? { version: 1, hooks: {} } : { custom: true };
    writeFileSync(path, JSON.stringify(original));
    const first = setup(cwd, harness);
    assert.equal(first.status, 0, "setup-registration\n" + first.stderr);
    assert.equal(JSON.parse(first.stdout).changed, true);
    const config = JSON.parse(readFileSync(path, "utf8"));
    const runtime = join(integrations, harness, "runtime");
    const manifest = JSON.parse(
      readFileSync(
        join(runtime, ["codex", "claude-code"].includes(harness) ? "hooks/hooks.json" : "hooks.json"),
        "utf8",
      ),
    );
    assert.deepEqual(config, { ...original, ...manifest });
    for (const name of [planner, worker]) {
      const profile = readFileSync(join(cwd, agents, name), "utf8");
      if (harness === "claude-code") {
        const metadata = parse(profile.split(/^---$/m)[1]);
        assert.deepEqual(
          metadata.skills,
          name === planner
            ? ["task-understanding", "spec-driven-development", "test-driven-development"]
            : ["test-driven-development"],
        );
        assert.ok(!profile.includes("CLAUDE_PLUGIN_ROOT"));
      } else {
        assert.ok(!profile.includes("{{role_skills}}"));
        assert.ok(profile.includes(name === planner ? "spec-driven-development" : "test-driven-development"));
      }
    }
    for (const skill of ["task-understanding", "spec-driven-development", "test-driven-development"]) {
      const file = join(skill, "SKILL.md");
      const directory = harness === "claude-code" ? ".claude/skills" : ".agents/skills";
      assert.deepEqual(readFileSync(join(cwd, directory, file)), readFileSync(join(workspaceSkills, file)));
    }
    const second = setup(cwd, harness);
    assert.equal(second.status, 0, second.stderr);
    assert.equal(JSON.parse(second.stdout).changed, false);
    assert.equal(existsSync(join(cwd, "unused.sqlite")), false);
  }
});

test("setup preflights hooks and profiles before writing either", (t) => {
  const root = mkdtempSync(join(tmpdir(), "sdd-setup-conflict-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const [harness, hooks, agents, planner, worker] of setupTargets) {
    const cwd = join(root, harness);
    const path = join(cwd, hooks);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, "{");
    const invalid = setup(cwd, harness);
    assert.match(invalid.stderr, /Invalid JSON/, "setup-preflight");
    assert.equal(invalid.status, 2);
    assert.equal(existsSync(join(cwd, agents, worker)), false);
    assert.equal(existsSync(join(cwd, ".agents/skills")), false);
    rmSync(path);
    mkdirSync(join(cwd, agents), { recursive: true });
    writeFileSync(join(cwd, agents, planner), "custom");
    const conflict = setup(cwd, harness);
    assert.equal(conflict.status, 2);
    assert.match(conflict.stderr, /different subagent definition/);
    assert.equal(existsSync(path), false);
    assert.equal(existsSync(join(cwd, agents, worker)), false);
    assert.equal(readFileSync(join(cwd, agents, planner), "utf8"), "custom");
  }
});

test("setup reports incomplete rollback and attempts the remaining restorations", (t) => {
  const cwd = mkdtempSync(join(tmpdir(), "sdd-setup-rollback-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const hooks = join(cwd, ".codex", "hooks.json");
  const planner = join(cwd, ".codex", "agents", "sdd_planner.toml");
  const worker = join(cwd, ".codex", "agents", "sdd_tdd_worker.toml");
  const code = `
    import fs from "node:fs";
    import { syncBuiltinESMExports } from "node:module";
    const { linkSync, unlinkSync } = fs;
    fs.linkSync = (source, target) => {
      if (target === ${JSON.stringify(hooks)}) throw new Error("hook registration failed");
      return linkSync(source, target);
    };
    fs.unlinkSync = (path) => {
      if (path === ${JSON.stringify(planner)}) throw new Error("planner rollback failed");
      return unlinkSync(path);
    };
    syncBuiltinESMExports();
    process.argv = [process.execPath, ${JSON.stringify(cli)}, "setup", "--harness", "codex"];
    await import(${JSON.stringify(new URL("../../cli/sdd.mjs", import.meta.url).href)});
  `;
  const result = spawnSync(process.execPath, ["--input-type=module", "-e", code], {
    cwd,
    env: { PATH: process.env.PATH, SDD_WORKSPACE: cwd, SDD_DB: join(cwd, "unused.sqlite") },
    encoding: "utf8",
  });
  assert.match(
    result.stderr,
    /Could not update workspace registrations: hook registration failed/,
    "rollback-original-error",
  );
  assert.match(result.stderr, /sdd_planner\.toml.*planner rollback failed/);
  assert.equal(result.status, 2);
  assert.equal(existsSync(hooks), false);
  assert.equal(existsSync(planner), true);
  assert.equal(existsSync(worker), false);
  assert.equal(existsSync(join(cwd, ".agents", "skills", "test-driven-development", "SKILL.md")), false);
});

test("setup upgrades shipped planners to the consolidated skill", (t) => {
  const root = mkdtempSync(join(tmpdir(), "sdd-skill-upgrade-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const [harness, , agents, planner] of setupTargets) {
    const cwd = join(root, harness);
    const path = join(cwd, agents, planner);
    mkdirSync(dirname(path), { recursive: true });
    const fixture = new URL("../fixtures/subagent-profiles/" + harness + "-" + planner, import.meta.url);
    const previous = readFileSync(fixture, "utf8");
    writeFileSync(
      path,
      harness === "claude-code"
        ? previous.replaceAll("sdd-space-runtime:", "").replaceAll("${CLAUDE_PLUGIN_ROOT}/skills/", ".claude/skills/")
        : previous,
    );
    const skills = join(cwd, harness === "claude-code" ? ".claude/skills" : ".agents/skills");
    const oldSkill = join(skills, "sdd-planning/SKILL.md");
    mkdirSync(dirname(oldSkill), { recursive: true });
    const originalSkill = readFileSync(
      new URL("../fixtures/subagent-profiles/sdd-planning.md", import.meta.url),
      "utf8",
    );
    writeFileSync(oldSkill, originalSkill);
    const result = setup(cwd, harness);
    assert.equal(result.status, 0, "planner-upgrade\n" + result.stderr);
    const profile = readFileSync(path, "utf8");
    assert.equal(existsSync(oldSkill), false, "planner-upgrade");
    assert.ok(profile.includes("spec-driven-development"), "planner-upgrade");
    assert.ok(existsSync(join(skills, "spec-driven-development/references/ticket-templates.md")));
    mkdirSync(dirname(oldSkill), { recursive: true });
    writeFileSync(oldSkill, "custom skill");
    assert.equal(JSON.parse(setup(cwd, harness).stdout).changed, false);
    assert.equal(readFileSync(oldSkill, "utf8"), "custom skill");
  }
});

test("workflow stages resolve consolidated skills through the workspace catalog", () => {
  const root = fileURLToPath(new URL("../../../", import.meta.url));
  const run = (...args: string[]) =>
    JSON.parse(
      execFileSync(process.execPath, [cli, ...args, "--json"], {
        cwd: root,
        env: { PATH: process.env.PATH, SDD_WORKSPACE: root },
        encoding: "utf8",
      }),
    );
  const catalog = run("skills").skills;
  const names = new Set(catalog.map((skill: { name: string }) => skill.name));
  assert.ok(names.has("spec-driven-development") && names.has("task-execution"), "skill-routing");
  for (const retired of ["sdd-planning", "write-product-specs", "task-implement", "parallel-execution"]) {
    assert.equal(names.has(retired), false);
  }
  assert.equal(run("skills", "--capability", "parallel-execution").selected.name, "task-execution");
  for (const [workflow, stage, skill] of [
    ["documentation", "write", "spec-driven-development"],
    ["task-planning", "plan", "spec-driven-development"],
    ["task-implementation", "implement", "task-execution"],
    ["task-implementation", "verify", "test-driven-development"],
    ["design-extraction", "inspect", "task-execution"],
    ["codebase-bootstrap", "scan", "task-execution"],
  ]) {
    const nodes = run("workflow", workflow).nodes;
    assert.ok(nodes.find((node: { key: string }) => node.key === stage).skills.includes(skill));
    for (const node of nodes) {
      for (const required of node.skills ?? []) assert.ok(names.has(required), required);
    }
  }
});
