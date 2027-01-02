import { createHash } from "node:crypto";
import { existsSync, lstatSync, readFileSync } from "node:fs";
import { dirname, join, sep } from "node:path";
import { fail } from "./errors.mjs";

const profiles = {
  "claude-code": {
    previousPlanner: [
      "3703066c283c813bfbe5ca6dc3e185e08f4de6166f0e480a158d1d5b6c88126b",
      "963012303817763a013ac96974c8f8b2259725f859409d3e862e887307efa10b",
    ],
    directory: ".claude",
    worker: "sdd-tdd-worker.md",
    planner: "sdd-planner.md",
    previousWorker: ["b06b5090d2f745fa4c091f7bdfc9ca86717cba254111c6c27b9f18c47b2d6e48"],
  },
  copilot: {
    previousPlanner: [
      "cf6cb4e7fdfc9de0a16fa034eabb1b272946775438a41637fd2425fd77b9b21a",
      "1cff93cf6b9e5ce0c149ad90dfc20dd02033bf1ee1fb8befb218546fe6db82dd",
      "103237807ff2a7d30f1eae771d6c382486f0332f5d9a5e1684f877a2ab8a2cf5",
    ],
    directory: ".github",
    worker: "sdd-tdd-worker.agent.md",
    planner: "sdd-planner.agent.md",
    previousWorker: [
      "346afda93d1ffddd8c205f71c7985e36669f374cb165fabcbe76d8c2218935cf",
      "4604276fdda2e90f22ee3abf961ed03dc563e681cfa1692b9d532f28b971e576",
    ],
  },
  codex: {
    previousPlanner: [
      "b55d7402cc84f02f91a155eb1d07ec801f0563e48c7b87807bba93f1ec464a47",
      "ef9b2e21ea288e4f3d281a7ca238522ca57587a08a90c4e3e910e44b290001a3",
      "7344f0ae293075697307d718e920106a831f67329ceb1d8f43ebf35c66b5ce13",
    ],
    directory: ".codex",
    worker: "sdd_tdd_worker.toml",
    planner: "sdd_planner.toml",
    previousWorker: [
      "c69bab34b549b097e65d1ff9fffce64284ac5fb1afc34729b520b1eaa41e57a8",
      "c4470ec19c1a2ebc9090651ef5b1d4ecf6244bff71190042d659f59279c881eb",
      "83499371d938dacac94743017bd25976a4e29a7a379ef01f8d7b6b1a03980e89",
    ],
  },
  antigravity: {
    previousPlanner: [
      "a05606df78f09adf4d34abe707b3fdb4bf6433d58bdc8a3c913b4a2dcb06bb9d",
      "75c1d2bd6d9fa69f15f5043c816f65cf55f6fd23118f637877820618e85cfcf3",
    ],
    directory: ".agents",
    worker: "sdd-tdd-worker.md",
    planner: "sdd-planner.md",
    previousWorker: [
      "aa4d592655eb455489e678f44ccd807ba7d136e22ca9d086c2f62b3fbbc2850e",
      "273f10e90955fe2bb0c32fc83ea05b55bf60a38ff72a23b99f5145d2951d2739",
    ],
  },
};
const skillFiles = [
  "task-understanding/SKILL.md",
  "spec-driven-development/SKILL.md",
  "spec-driven-development/references/ticket-templates.md",
  "spec-driven-development/references/order-submission-plan.md",
  "test-driven-development/SKILL.md",
  "test-driven-development/references/native-verification.md",
];

export const workspaceSubagentHarnesses = ["codex", "antigravity"];

const packagedSkills = new URL("../.agents/skills/", import.meta.url);
const skills = existsSync(new URL(skillFiles[0], packagedSkills))
  ? packagedSkills
  : new URL("../../.agents/skills/", import.meta.url);

function inspectPath(root, relativePath, kind) {
  const path = join(root, relativePath);
  let directory = root;
  for (const segment of dirname(relativePath).split(sep)) {
    directory = join(directory, segment);
    const entry = lstatSync(directory, { throwIfNoEntry: false });
    if (entry && !entry.isDirectory()) fail(`Expected a workspace directory at ${directory}`);
  }
  const existing = lstatSync(path, { throwIfNoEntry: false });
  if (existing && !existing.isFile()) fail(`Expected a regular ${kind} file at ${path}`);
  return { path, existing };
}

function inspectFile(root, { relativePath, source, kind, previous, localClaude }) {
  const { path, existing } = inspectPath(root, relativePath, kind);
  const contents = localClaude
    ? Buffer.from(
        readFileSync(source, "utf8")
          .replaceAll("sdd-space-runtime:", "")
          .replaceAll("${CLAUDE_PLUGIN_ROOT}/skills/", ".claude/skills/"),
      )
    : readFileSync(source);
  if (!existing) return { path, contents, matches: false };

  const installed = readFileSync(path);
  const matches = installed.equals(contents);
  if (!matches && !previous?.includes(createHash("sha256").update(installed).digest("hex"))) {
    fail(`A different ${kind} definition already exists at ${path}`);
  }
  return { path, contents, original: installed, mode: existing.mode, matches };
}

export function planSubagents(root, harness, install) {
  if (!Object.hasOwn(profiles, harness)) fail("Expected --harness codex, antigravity, claude-code or copilot");
  const { directory, worker, planner, previousWorker, previousPlanner } = profiles[harness];
  const config = join(directory, "agents");
  const localClaude = harness === "claude-code";
  const source = new URL(`../integrations/${harness}/runtime/agents/`, import.meta.url);
  const assets = [
    {
      relativePath: join(config, worker),
      source: new URL(worker, source),
      kind: "subagent",
      localClaude,
      previous: previousWorker,
    },
    {
      relativePath: join(config, planner),
      source: new URL(planner, source),
      kind: "subagent",
      localClaude,
      previous: previousPlanner,
    },
  ];
  if (install) {
    assets.unshift(
      ...skillFiles.map((file) => ({
        relativePath: join(localClaude ? ".claude" : ".agents", "skills", file),
        source: new URL(file, skills),
        kind: "skill",
      })),
    );
  }

  const files = assets.map((asset) => inspectFile(root, asset));
  const changes = files
    .filter((file) => (install ? !file.matches : file.original))
    .map((file) => ({ ...file, remove: !install }));
  if (install) {
    const oldSkill = join(localClaude ? ".claude" : ".agents", "skills", "sdd-planning", "SKILL.md");
    const { path, existing } = inspectPath(root, oldSkill, "skill");
    if (existing) {
      const original = readFileSync(path);
      // Retire only the exact standalone planning skill shipped before consolidation.
      if (
        createHash("sha256").update(original).digest("hex") ===
        "49d159052e5740c5286eebcea3893a3a3d55478e3640f096e969de1bc34e5ef8"
      ) {
        changes.push({ path, original, mode: existing.mode, remove: true });
      }
    }
  }
  return { path: join(root, config, worker), changes };
}
