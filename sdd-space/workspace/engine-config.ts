import { createHash } from "node:crypto";
import { existsSync, lstatSync, readdirSync, readFileSync, realpathSync, unlinkSync, writeFileSync, linkSync } from "node:fs";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import {
  defaultWorkspaceConfig,
  workspaceConfig,
  canonicalWorkspaceConfig,
  type WorkspaceConfig,
} from "../sdd/contracts/workspace-config.ts";

export const workspaceConfigFileName = "sdd.workspace.json";

export type WorkspaceConfigView = {
  path: string;
  config_revision: string;
  config: WorkspaceConfig;
};

export type WorkspaceConfigDiagnostic = {
  file: string;
  field: string;
  code: string;
  message: string;
};

function diagnostic(field: string, code: string, message: string): never {
  throw Object.assign(new Error(message), {
    workspaceConfig: { file: workspaceConfigFileName, field, code, message } satisfies WorkspaceConfigDiagnostic,
  });
}

function sourceRoots(root: string) {
  const source = join(root, "source");
  if (!existsSync(source) || !lstatSync(source).isDirectory()) return [];
  const items = readdirSync(source, { withFileTypes: true });
  const entries = items
    .filter((entry) => entry.isDirectory())
    .map((entry) => `source/${entry.name}`)
    .sort();
  return entries.length ? entries : items.length ? ["source"] : [];
}

function normalizeSources(root: string, sources: string[]) {
  const workspace = realpathSync(root);
  const normalized = sources.map((source) => {
    if (isAbsolute(source)) diagnostic("sources", "absolute-path", "Source path must be workspace-relative");
    const value = source.replaceAll("\\", "/").replace(/^\.\//, "").replace(/\/$/, "");
    if (!value || value === "." || value.split("/").includes(".."))
      diagnostic("sources", "path-traversal", "Source path must stay inside the workspace");
    const target = resolve(workspace, value);
    const inside = relative(workspace, target);
    if (inside === ".." || inside.startsWith(`..${sep}`) || isAbsolute(inside))
      diagnostic("sources", "outside-workspace", "Source path must stay inside the workspace");
    if (existsSync(target)) {
      const real = realpathSync(target);
      const realInside = relative(workspace, real);
      if (realInside === ".." || realInside.startsWith(`..${sep}`) || isAbsolute(realInside))
        diagnostic("sources", "symlink-outside-workspace", "Source symlink must resolve inside the workspace");
    }
    return value;
  });
  if (new Set(normalized).size !== normalized.length) diagnostic("sources", "duplicate", "Source paths must be unique");
  return [...normalized].sort();
}

function parseConfig(root: string, raw: string): WorkspaceConfig {
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch (error) {
    diagnostic("$", "invalid-json", error instanceof Error ? error.message : "Invalid JSON");
  }
  const parsed = workspaceConfig.safeParse(value);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    diagnostic(issue.path.join(".") || "$", "invalid-schema", issue.message);
  }
  return { ...parsed.data, sources: normalizeSources(root, parsed.data.sources) };
}

function writeDefault(root: string, path: string) {
  const config: WorkspaceConfig = { ...defaultWorkspaceConfig, sources: sourceRoots(root) };
  const temporary = `${path}.${process.pid}.${Math.random().toString(16).slice(2)}.tmp`;
  writeFileSync(temporary, `${JSON.stringify(config, null, 2)}\n`, { mode: 0o600 });
  try {
    linkSync(temporary, path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
  } finally {
    try {
      unlinkSync(temporary);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }
}

export function workspaceConfigPath(root: string) {
  return join(root, workspaceConfigFileName);
}

function workspaceConfigRevision(config: WorkspaceConfig) {
  return createHash("sha256").update(canonicalWorkspaceConfig(config)).digest("hex");
}

export function loadWorkspaceConfig(root: string): WorkspaceConfigView {
  const workspace = realpathSync(root);
  const path = workspaceConfigPath(workspace);
  if (!existsSync(path)) writeDefault(workspace, path);
  const config = parseConfig(workspace, readFileSync(path, "utf8"));
  return { path: workspaceConfigFileName, config_revision: workspaceConfigRevision(config), config };
}
