import { redactSensitiveValue } from "../gateway/security.ts";

export function recordAudit(
  db: any,
  input: {
    action: string;
    status: string;
    actor?: string;
    remoteAddress?: string;
    detail?: unknown;
  },
) {
  const detail = JSON.stringify(redactSensitiveValue(input.detail || {}));
  db.prepare(
    "INSERT INTO gateway_audit_events(action, status, actor, remote_address, detail, created_at) VALUES (?, ?, ?, ?, ?, ?)",
  ).run(
    input.action,
    input.status,
    input.actor || "operator",
    input.remoteAddress || "",
    detail,
    new Date().toISOString(),
  );
}

export function listAudit(db: any, limit = 50) {
  const safeLimit = Math.max(1, Math.min(Number(limit) || 50, 200));
  return db
    .prepare(
      "SELECT id, action, status, actor, remote_address, detail, created_at FROM gateway_audit_events ORDER BY id DESC LIMIT ?",
    )
    .all(safeLimit)
    .map((row: any) => ({ ...row, detail: JSON.parse(row.detail || "{}") }));
}
