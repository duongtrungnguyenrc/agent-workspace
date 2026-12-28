import type { DatabaseSync } from "node:sqlite";

export const runtimeLogLimit = 2000;

export function initializeRuntimeLogs(db: DatabaseSync) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS runtime_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
      source TEXT NOT NULL, event TEXT NOT NULL, action TEXT, ticket_id INTEGER,
      outcome TEXT NOT NULL, reason TEXT, duration_ms INTEGER NOT NULL
    );
    CREATE TRIGGER IF NOT EXISTS runtime_logs_retention AFTER INSERT ON runtime_logs
    WHEN NEW.id > 10000 BEGIN
      DELETE FROM runtime_logs WHERE id <= NEW.id - 10000;
    END;
  `);
}

type Observation = {
  source: string;
  event: string;
  ticket?: number;
  action?: string;
  outcome: "injected" | "allowed" | "denied" | "ok" | "error" | "blocked";
  reason?: string;
  output?: unknown;
};

// Capture only the final adapter response. Never serialize the invocation or internal exceptions.
export function recordRuntimeLog(database: DatabaseSync | (() => DatabaseSync), start: number, row: Observation) {
  try {
    const db = typeof database === "function" ? database() : database;
    const duration = Math.max(0, Math.round(performance.now() - start));
    db.prepare(
      `INSERT INTO runtime_logs(source,event,ticket_id,action,outcome,reason,duration_ms,output)
      VALUES(?,?,?,?,?,?,?,?)`,
    ).run(
      row.source,
      row.event,
      Number.isSafeInteger(row.ticket) && Number(row.ticket) > 0 ? Number(row.ticket) : null,
      row.action ?? null,
      row.outcome,
      row.reason ?? null,
      duration,
      JSON.stringify(row.output) ?? null,
    );
  } catch {
    // Diagnostic failure must never replace a tool response or a policy denial.
  }
}

export function runtimeLogPage(db: DatabaseSync, after: number) {
  const events = db
    .prepare(
      "SELECT id,created_at,source,event,action,ticket_id,outcome,reason,duration_ms FROM runtime_logs WHERE id > ? ORDER BY id DESC LIMIT ?",
    )
    .all(after, runtimeLogLimit + 1);
  const truncated = events.length > runtimeLogLimit;
  if (truncated) events.pop();
  return { events, truncated };
}

export function runtimeLogDetail(db: DatabaseSync, id: number) {
  const row = db.prepare("SELECT output FROM runtime_logs WHERE id = ?").get(id);
  if (!row) return undefined;
  return { output: typeof row.output === "string" ? JSON.parse(row.output) : null };
}
