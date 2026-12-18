import { now } from "./command-values.mjs";

export function recordWorkspaceRevision(db, kind, name, change, summary = "", actor = "user") {
  db.prepare(
    "INSERT INTO workspace_revisions(kind, name, change, actor, summary, created_at) VALUES (?, ?, ?, ?, ?, ?)",
  ).run(kind, String(name || ""), change, actor, String(summary || ""), now());
}

export function setting(db, key, fallback = null) {
  const row = db.prepare("SELECT value FROM workspace_settings WHERE key = ?").get(key);
  return row ? row.value : fallback;
}

export function setSetting(db, key, value) {
  db.prepare(
    "INSERT INTO workspace_settings(key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
  ).run(key, String(value), now());
}
