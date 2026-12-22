import { existsSync, readdirSync, statSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { hasWorkspaceStorage, workspaceEnv } from "./storage.ts";

/**
 * The workspace an invocation belongs to, found by walking up from where it was run. An agent works in whatever
 * directory the task put it in, and before this the CLI read `.sdd-space` relative to that directory alone: from a
 * subfolder it silently opened an empty database and reported that every ticket was missing.
 */
function findUpwards(from, matches) {
  let current = resolve(from);
  for (;;) {
    if (matches(current)) return current;
    const parent = dirname(current);
    if (parent === current) return null;
    current = parent;
  }
}

function resolveWorkspaceRoot(from = process.cwd()) {
  return (
    findUpwards(from, hasWorkspaceStorage) ||
    findUpwards(from, (root) => existsSync(join(root, ".git"))) ||
    resolve(from)
  );
}

// Workspace-level configuration the agent follows. Skills are directories under .agents/skills whose SKILL.md
// frontmatter (`name`, `description`) is the whole contract; task workflows are Markdown documents under
// .agents/workflows/**/*.md that an agent can read directly, and a skill points at one through its `workflow` frontmatter.
const configuredWorkspace = workspaceEnv("WORKSPACE");
const workspaceRoot = configuredWorkspace ? resolve(configuredWorkspace) : resolveWorkspaceRoot();
const agentsDir = join(workspaceRoot, ".agents");
const skillsDir = join(agentsDir, "skills");
const skillTemplateDir = join(agentsDir, "templates", "plugin-skill");
const workflowsDir = join(agentsDir, "workflows");
const jsonWorkflowPath = join(agentsDir, "workflow.json");
function toPosix(path) {
  return path.split(sep).join("/");
}

function walkFiles(dir, base = dir) {
  const files = [];
  for (const entry of readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    if (entry.name.startsWith(".")) continue;
    const full = join(dir, entry.name);
    let stat;
    try {
      stat = statSync(full);
    } catch {
      continue;
    }
    if (stat.isDirectory()) {
      files.push(...walkFiles(full, base));
      continue;
    }
    if (!stat.isFile()) continue;
    files.push({
      path: toPosix(relative(base, full)),
      full,
      size: stat.size,
      mtime: stat.mtimeMs,
    });
  }
  return files;
}

export { workspaceRoot, agentsDir, skillsDir, skillTemplateDir, workflowsDir, jsonWorkflowPath, toPosix, walkFiles };
