import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { loadWorkspaceConfig } from "./engine-config.ts";

// Recognize existing installations during the storage-name transition.
const previousName = "vibe-kanban";
const previousEnvPrefix = "VIBE_KANBAN_";
const previousDirectory = "." + previousName;
const previousDatabase = previousName + ".sqlite";

export const storageDirectoryName = ".sdd-space";
export const databaseName = "workspace.sqlite";

export function workspaceEnv(name: string) {
  return process.env["SDD_" + name] || process.env[previousEnvPrefix + name];
}

export function workspaceDirectory(root: string) {
  const current = join(root, storageDirectoryName);
  const previous = join(root, previousDirectory);
  return !existsSync(current) && existsSync(previous) ? previous : current;
}

export function hasWorkspaceStorage(root: string) {
  return existsSync(join(root, storageDirectoryName)) || existsSync(join(root, previousDirectory));
}

export function workspaceDatabasePath(root: string) {
  const directory = workspaceDirectory(root);
  const current = join(directory, databaseName);
  const previous = join(directory, previousDatabase);
  const configured = workspaceEnv("DB");
  if (configured) return resolve(configured);
  const configuredInWorkspace = loadWorkspaceConfig(root).config.storage?.database;
  if (configuredInWorkspace) {
    const configuredPath = resolve(root, configuredInWorkspace);
    // Keep the storage rename compatibility for a generated default config. An
    // explicitly configured custom path always wins, even before its first use.
    if (configuredPath !== resolve(root, ".sdd-space/workspace.sqlite")) return configuredPath;
    if (!existsSync(configuredPath) && existsSync(previous)) return resolve(previous);
    return configuredPath;
  }
  return resolve(existsSync(current) || !existsSync(previous) ? current : previous);
}

export function configFile(...parts: string[]) {
  const current = join(homedir(), ".config", "sdd-space", ...parts);
  const previous = join(homedir(), ".config", previousName, ...parts);
  return !existsSync(current) && existsSync(previous) ? previous : current;
}

export function backupDatabasePath(bundle: string) {
  const current = join(bundle, databaseName);
  return existsSync(current) ? current : join(bundle, previousDatabase);
}

export function isWorkspaceStoragePath(path: string) {
  const top = path.split(/[\\/]/, 1)[0];
  return top === storageDirectoryName || top === previousDirectory;
}
