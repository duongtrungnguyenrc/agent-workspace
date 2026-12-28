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
import { isDeepStrictEqual } from "node:util";
import { join } from "node:path";
import codexPlugin from "../integrations/codex/runtime/hooks/hooks.json" with { type: "json" };
import { fail } from "./errors.mjs";

const codexCommand = "sdd agent-hooks dispatch --harness codex";
const isRecord = (value) => value !== null && typeof value === "object" && !Array.isArray(value);

const antigravityHandler = { type: "command", command: "sdd agent-hooks dispatch --harness antigravity" };
const startMatcher = "call_mcp_tool|mcp_sdd_workspace_ticket_move|mcp_sdd_workspace_ticket_request_review";
const progressMatcher = startMatcher + "|mcp_sdd_workspace_ticket_progress_log";
const commandMatcher = startMatcher + "|run_command|shell|shell_command|bash|terminal|execute_command|local_shell";
function antigravityDefinition(matcher) {
  const tools = [{ matcher, hooks: [antigravityHandler] }];
  return {
    SessionStart: [antigravityHandler],
    PreInvocation: [antigravityHandler],
    PreToolUse: tools,
    PostToolUse: tools,
  };
}
const antigravityHooks = antigravityDefinition(
  commandMatcher +
    "|mcp_sdd_workspace_ticket_(progress_log|update|add_commit|pr|pipeline|planning_context|conflict_context|conflict_assess)|Edit|Write|MultiEdit|edit|create|write_file|replace_file_content|multi_replace_file_content|write_to_file|apply_patch",
);

function updateAntigravity(config, install, path) {
  const key = "sdd-space";
  const registered = Object.hasOwn(config, key);
  const upgrade =
    registered &&
    [startMatcher, progressMatcher, commandMatcher + "|mcp_sdd_workspace_ticket_progress_log"].some((m) =>
      isDeepStrictEqual(config[key], antigravityDefinition(m)),
    );
  if (registered && !upgrade && !isDeepStrictEqual(config[key], antigravityHooks)) {
    fail(`A different ${key} definition already exists in ${path}`);
  }
  if (registered === install && !upgrade) return false;
  if (install) config[key] = antigravityHooks;
  else delete config[key];
  return true;
}

export function configureWorkspaceHook(root, harness, install) {
  const antigravity = harness === "antigravity";
  const dir = join(root, antigravity ? ".agents" : ".codex");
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
  if (!isRecord(config)) fail(`Invalid hook configuration in ${path}`);
  const changed = antigravity ? updateAntigravity(config, install, path) : updateCodex(config, install, path);
  if (!changed) return { path, changed: false };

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

function updateCodex(config, install, path) {
  if (Object.hasOwn(config, "hooks") && !isRecord(config.hooks)) {
    fail(`Invalid hooks object in ${path}`);
  }
  const hooks = config.hooks ?? {};
  const isSdd = (hook) => hook?.type === "command" && hook.command === codexCommand;
  let changed = false;
  for (const [event, handlers] of Object.entries(codexPlugin.hooks)) {
    const groups = Object.hasOwn(hooks, event) ? hooks[event] : [];
    if (!Array.isArray(groups) || groups.some((group) => !isRecord(group) || !Array.isArray(group.hooks))) {
      fail(`Invalid ${event} hook groups in ${path}`);
    }
    const registered = groups.some((group) => group.hooks.some(isSdd));
    if (install && registered && ["PreToolUse", "PostToolUse"].includes(event)) {
      const previous = [
        "^mcp__sdd_workspace__ticket_(move|request_review)$",
        "^mcp__sdd_workspace__ticket_(move|progress_log|request_review)$",
        "^(mcp__sdd_workspace__ticket_(move|progress_log|request_review)|shell|shell_command|bash|terminal|run_command|execute_command|local_shell)$",
      ];
      hooks[event] = groups.map((group) => {
        if (!previous.includes(group.matcher) || !isDeepStrictEqual(group, { ...handlers[0], matcher: group.matcher }))
          return group;
        changed = true;
        return handlers[0];
      });
    }
    if (registered === install) continue;
    const next = install
      ? [...groups, ...handlers]
      : groups.flatMap((group) => {
          const remaining = group.hooks.filter((hook) => !isSdd(hook));
          if (remaining.length === group.hooks.length) return [group];
          return remaining.length ? [{ ...group, hooks: remaining }] : [];
        });
    if (next.length) hooks[event] = next;
    else delete hooks[event];
    changed = true;
  }
  if (changed) config.hooks = hooks;
  return changed;
}
