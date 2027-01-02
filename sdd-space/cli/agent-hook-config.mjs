import { lstatSync, readFileSync } from "node:fs";
import { isDeepStrictEqual } from "node:util";
import { join } from "node:path";
import antigravityManifest from "../integrations/antigravity/runtime/hooks.json" with { type: "json" };
import codexPlugin from "../integrations/codex/runtime/hooks/hooks.json" with { type: "json" };
import claudePlugin from "../integrations/claude-code/runtime/hooks/hooks.json" with { type: "json" };
import copilotPlugin from "../integrations/copilot/runtime/hooks.json" with { type: "json" };
import { fail } from "./errors.mjs";

const registrations = {
  codex: [".codex/hooks.json", codexPlugin],
  antigravity: [".agents/hooks.json", antigravityManifest],
  "claude-code": [".claude/settings.local.json", claudePlugin],
  copilot: [".github/hooks/sdd-space.json", copilotPlugin],
};
const isRecord = (value) => value !== null && typeof value === "object" && !Array.isArray(value);

const antigravityHooks = antigravityManifest["sdd-space"];
const startMatcher = "call_mcp_tool|mcp_sdd_workspace_ticket_move|mcp_sdd_workspace_ticket_request_review";
const progressMatcher = startMatcher + "|mcp_sdd_workspace_ticket_progress_log";
const commandMatcher = startMatcher + "|run_command|shell|shell_command|bash|terminal|execute_command|local_shell";
function previousAntigravityDefinition(matcher) {
  const tools = [{ ...antigravityHooks.PreToolUse[0], matcher }];
  return { ...antigravityHooks, PreToolUse: tools, PostToolUse: tools };
}

function updateAntigravity(config, install, path) {
  const key = "sdd-space";
  const registered = Object.hasOwn(config, key);
  const upgrade =
    registered &&
    [startMatcher, progressMatcher, commandMatcher + "|mcp_sdd_workspace_ticket_progress_log"].some((m) =>
      isDeepStrictEqual(config[key], previousAntigravityDefinition(m)),
    );
  if (registered && !upgrade && !isDeepStrictEqual(config[key], antigravityHooks)) {
    fail(`A different ${key} definition already exists in ${path}`);
  }
  if (registered === install && !upgrade) return false;
  if (install) config[key] = antigravityHooks;
  else delete config[key];
  return true;
}

export function planWorkspaceHook(root, harness, install, strict = false) {
  const [relativePath, manifest] = registrations[harness];
  const path = join(root, relativePath);
  let directory = root;
  for (const part of relativePath.split("/").slice(0, -1)) {
    directory = join(directory, part);
    const entry = lstatSync(directory, { throwIfNoEntry: false });
    if (entry && !entry.isDirectory()) fail(`Expected a workspace directory at ${directory}`);
  }
  const existing = lstatSync(path, { throwIfNoEntry: false });
  if (existing && !existing.isFile()) fail(`Expected a regular hook configuration file at ${path}`);
  const original = existing ? readFileSync(path) : undefined;
  let config;
  try {
    config = JSON.parse(original ?? "{}");
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    fail(`Invalid JSON in ${path}: ${error.message}`);
  }
  if (!isRecord(config)) fail(`Invalid hook configuration in ${path}`);
  if (harness === "copilot" && existing && config.version !== 1) fail(`Expected Copilot hooks version 1 in ${path}`);
  if (harness === "copilot") config.version = 1;
  const changed =
    harness === "antigravity"
      ? updateAntigravity(config, install, path)
      : updateHooks(config, install, path, manifest.hooks, harness, strict);
  return {
    path,
    changed,
    original,
    mode: existing?.mode ?? 0o600,
    contents: Buffer.from(JSON.stringify(config, null, 2) + "\n"),
  };
}

function updateHooks(config, install, path, definitions, harness, strict) {
  if (Object.hasOwn(config, "hooks") && !isRecord(config.hooks)) {
    fail(`Invalid hooks object in ${path}`);
  }
  const hooks = config.hooks ?? {};
  const isSdd = (hook) =>
    (hook?.type === "command" && hook.command === `sdd agent-hooks dispatch --harness ${harness}`) ||
    (harness === "copilot" &&
      typeof hook?.command === "string" &&
      hook.command.startsWith("sdd agent-hooks dispatch --harness copilot --event "));
  let changed = false;
  for (const [event, handlers] of Object.entries(definitions)) {
    const groups = Object.hasOwn(hooks, event) ? hooks[event] : [];
    if (
      !Array.isArray(groups) ||
      groups.some((group) => !isRecord(group) || (harness !== "copilot" && !Array.isArray(group.hooks)))
    ) {
      fail(`Invalid ${event} hook groups in ${path}`);
    }
    if (harness === "copilot") {
      const registered = groups.filter(isSdd);
      if (registered.length && !isDeepStrictEqual(registered, handlers)) fail(`Different SDD hooks in ${path}`);
      if (!registered.length) {
        hooks[event] = [...groups, ...handlers];
        changed = true;
      }
      continue;
    }
    const registered = groups.some((group) => group.hooks.some(isSdd));
    if (harness === "codex" && install && registered && ["PreToolUse", "PostToolUse"].includes(event)) {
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
    if (
      strict &&
      registered &&
      !isDeepStrictEqual(
        hooks[event].filter((group) => group.hooks.some(isSdd)),
        handlers,
      )
    )
      fail(`Different SDD hooks in ${path}`);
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
