import {
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmdirSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { fail } from "./errors.mjs";

const codexCommand = "sdd agent-hooks dispatch --harness codex";
const managedTools = "^mcp__sdd_workspace__ticket_(move|request_review)$";
const events = ["SessionStart", "UserPromptSubmit", "PreToolUse", "PostToolUse", "SubagentStart", "SubagentStop", "SessionEnd"];
const isRecord = (value) => value !== null && typeof value === "object" && !Array.isArray(value);

export function configureCodexHook(root, install) {
  const dir = join(root, ".codex");
  const path = join(dir, "hooks.json");
  const existingDir = lstatSync(dir, { throwIfNoEntry: false });
  if (existingDir && !existingDir.isDirectory()) fail(`Expected a workspace directory at ${dir}`);
  if (!existingDir && !install) return { path, changed: false };
  const existing = lstatSync(path, { throwIfNoEntry: false });
  if (existing && !existing.isFile()) fail(`Expected a regular hook configuration file at ${path}`);
  const text = existing ? readFileSync(path, "utf8") : "{}";
  let config;
  try {
    config = JSON.parse(text);
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    fail(`Invalid JSON in ${path}: ${error.message}`);
  }
  if (!isRecord(config) || (Object.hasOwn(config, "hooks") && !isRecord(config.hooks))) {
    fail(`Invalid hooks object in ${path}`);
  }
  const hooks = config.hooks ?? {};
  const isSdd = (hook) => hook?.type === "command" && hook.command === codexCommand;
  let changed = false;
  for (const event of events) {
    const groups = Object.hasOwn(hooks, event) ? hooks[event] : [];
    if (!Array.isArray(groups) || groups.some((group) => !isRecord(group) || !Array.isArray(group.hooks))) {
      fail(`Invalid ${event} hook groups in ${path}`);
    }
    const registered = groups.some((group) => group.hooks.some(isSdd));
    if (registered === install) continue;
    const handler = { hooks: [{ type: "command", command: codexCommand }] };
    if (event === "PreToolUse" || event === "PostToolUse") handler.matcher = managedTools;
    const next = install
      ? [...groups, handler]
      : groups.flatMap((group) => {
          const remaining = group.hooks.filter((hook) => !isSdd(hook));
          if (remaining.length === group.hooks.length) return [group];
          return remaining.length ? [{ ...group, hooks: remaining }] : [];
        });
    if (next.length) hooks[event] = next;
    else delete hooks[event];
    changed = true;
  }
  if (!changed) return { path, changed: false };
  config.hooks = hooks;

  mkdirSync(dir, { recursive: true });
  const scratch = mkdtempSync(join(dir, ".sdd-hooks-"));
  const staged = join(scratch, "hooks.json");
  try {
    writeFileSync(staged, `${JSON.stringify(config, null, 2)}\n`, { mode: existing ? existing.mode & 0o777 : 0o600 });
    renameSync(staged, path);
  } finally {
    if (lstatSync(staged, { throwIfNoEntry: false })) unlinkSync(staged);
    rmdirSync(scratch);
  }
  return { path, changed: true };
}
