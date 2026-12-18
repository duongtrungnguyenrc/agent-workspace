import { isWorkspaceStoragePath, workspaceDirectory } from "../../workspace/storage.ts";
import { spawnSync } from "node:child_process";
import { mkdirSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { randomUUID } from "node:crypto";

const SKIP = new Set([
  ".git",
  "node_modules",
  "dist",
  "build",
  "out",
  "coverage",
  ".next",
  ".turbo",
  ".venv",
  "venv",
  "__pycache__",
  ".sdd-space",
]);
const WALK_LIMIT = 20_000;
const IMAGE_TYPES: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/gif": "gif",
  "image/webp": "webp",
};
const MAX_ATTACHMENT_BYTES = 8 * 1024 * 1024;

/** Files git already tracks are the ones worth offering, and git applies the ignore rules for free. */
function trackedFiles(root: string) {
  const result = spawnSync("git", ["-C", root, "ls-files", "--cached", "--others", "--exclude-standard"], {
    encoding: "utf8",
    timeout: 4_000,
    maxBuffer: 16 * 1024 * 1024,
  });
  if (result.error || result.status !== 0) return null;
  return String(result.stdout || "")
    .split("\n")
    .map((line) => line.trim())
    .filter((path) => path && !isWorkspaceStoragePath(path));
}

/** A workspace that is not a repository still has to be searchable, so walk it, bounded and without the usual noise. */
function walk(root: string) {
  const found: string[] = [];
  const queue: string[] = [root];
  while (queue.length && found.length < WALK_LIMIT) {
    const current = queue.shift() as string;
    let entries;
    try {
      entries = readdirSync(current, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (entry.name.startsWith(".") && entry.name !== ".github") continue;
      if (SKIP.has(entry.name)) continue;
      const full = join(current, entry.name);
      if (entry.isDirectory()) queue.push(full);
      else if (entry.isFile()) found.push(relative(root, full));
      if (found.length >= WALK_LIMIT) break;
    }
  }
  return found;
}

/**
 * Paths a person can point an agent at. Ranked the way a file picker should rank: an exact file name first, then a
 * name that starts with what was typed, then anything else that contains it, shortest path first within each group.
 */
export function listWorkspaceFiles(root: string, query = "", limit = 30) {
  const all = trackedFiles(root) || walk(root);
  const needle = query.trim().toLowerCase();
  const scored = [];
  for (const path of all) {
    const lower = path.toLowerCase();
    const name = lower.split("/").pop() || lower;
    if (!needle) {
      scored.push({ path, rank: 3 });
      continue;
    }
    if (name === needle) scored.push({ path, rank: 0 });
    else if (name.startsWith(needle)) scored.push({ path, rank: 1 });
    else if (name.includes(needle)) scored.push({ path, rank: 2 });
    else if (lower.includes(needle)) scored.push({ path, rank: 3 });
  }
  return scored
    .sort((a, b) => a.rank - b.rank || a.path.length - b.path.length || a.path.localeCompare(b.path))
    .slice(0, Math.max(1, Math.min(100, limit)))
    .map((entry) => entry.path);
}

/**
 * Keeps a pasted image where the agent can actually read it. Sandboxes are scoped to the workspace root, so an
 * attachment lives inside it, under the directory SDD Space already owns and git already ignores.
 */
export function saveWorkspaceAttachment(root: string, input: { contentType?: string; data?: string; name?: string }) {
  const contentType = String(input.contentType || "").toLowerCase();
  const extension = IMAGE_TYPES[contentType];
  if (!extension) throw new Error(`unsupported attachment type: ${contentType || "unknown"}`);
  const base64 = String(input.data || "").replace(/^data:[^,]+,/, "");
  if (!base64) throw new Error("attachment is empty");
  const bytes = Buffer.from(base64, "base64");
  if (!bytes.length) throw new Error("attachment is empty");
  if (bytes.length > MAX_ATTACHMENT_BYTES) throw new Error("attachment must not exceed 8 MB");
  const directory = join(workspaceDirectory(root), "attachments");
  mkdirSync(directory, { recursive: true });
  const file = `${randomUUID()}.${extension}`;
  writeFileSync(join(directory, file), bytes);
  const path = relative(root, join(directory, file)).split(sep).join("/");
  return {
    path,
    absolutePath: join(directory, file),
    bytes: bytes.length,
    contentType,
    name: String(input.name || file).slice(0, 120),
  };
}

export function assertDirectory(root: string) {
  if (!statSync(root).isDirectory()) throw new Error("workspace root must be a directory");
  return root.endsWith(sep) ? root.slice(0, -1) : root;
}
