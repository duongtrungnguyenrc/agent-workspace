import { linkSync, mkdirSync, mkdtempSync, renameSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fail } from "./errors.mjs";
import { planWorkspaceHook } from "./agent-hook-config.mjs";
import { planSubagents } from "./agent-subagent-config.mjs";

function writeRegistration({ path, contents, mode }, replace) {
  const directory = dirname(path);
  mkdirSync(directory, { recursive: true });
  const staging = mkdtempSync(join(directory, ".sdd-setup-"));
  try {
    const staged = join(staging, "config");
    writeFileSync(staged, contents, { mode: mode ? mode & 0o777 : 0o644 });
    if (replace) renameSync(staged, path);
    else linkSync(staged, path);
  } finally {
    rmSync(staging, { recursive: true, force: true });
  }
}

function applyRegistrations(files) {
  const applied = [];
  try {
    for (const file of files) {
      if (file.remove) unlinkSync(file.path);
      else writeRegistration(file, file.original);
      applied.push(file);
    }
  } catch (error) {
    const rollbackErrors = [];
    for (const file of applied.reverse()) {
      try {
        if (file.original) writeRegistration({ ...file, contents: file.original }, !file.remove);
        else unlinkSync(file.path);
      } catch (rollbackError) {
        rollbackErrors.push(`${file.path}: ${rollbackError.message}`);
      }
    }
    const pending = rollbackErrors.length ? `\nCould not restore:\n${rollbackErrors.join("\n")}` : "";
    fail(`Could not update workspace registrations: ${error.message}${pending}`);
  }
}

export function configureWorkspaceSubagent(root, harness, install) {
  const { path, changes } = planSubagents(root, harness, install);
  applyRegistrations(changes);
  return { path, changed: changes.length > 0 };
}

export function configureWorkspaceHook(root, harness, install) {
  const hook = planWorkspaceHook(root, harness, install);
  if (hook.changed) applyRegistrations([hook]);
  return { path: hook.path, changed: hook.changed };
}

export function setupHarness(root, harness) {
  const { changes } = planSubagents(root, harness, true);
  const hook = planWorkspaceHook(root, harness, true, true);
  if (hook.changed) changes.push(hook);
  applyRegistrations(changes);
  return { harness, changed: changes.length > 0, hooks: hook.path, updated: changes.map((file) => file.path) };
}
