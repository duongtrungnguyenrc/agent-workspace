import { randomUUID } from "node:crypto";

const now = () => new Date().toISOString();
const json = (value: string) => {
  try {
    return JSON.parse(value);
  } catch {
    return {};
  }
};

export type SuggestionRow = {
  id: string;
  kind: string;
  subjectType: string;
  subjectId: string;
  status: "open" | "accepted" | "dismissed" | "failed";
  title: string;
  body: string;
  payload: Record<string, unknown>;
  modelId: string;
  runId: string | null;
  createdAt: string;
  updatedAt: string;
};

const SELECT = `SELECT id, kind, subject_type AS subjectType, subject_id AS subjectId, status, title, body, payload,
  model_id AS modelId, run_id AS runId, created_at AS createdAt, updated_at AS updatedAt FROM assist_suggestions`;

/** Suggestions are rows, not side effects: each one is attached to what it is about and can be dismissed. */
export function createAssistRepository(db: any) {
  const hydrate = (row: any) =>
    row ? ({ ...row, payload: json(row.payload) } as SuggestionRow) : null;
  return {
    save(
      input: Partial<SuggestionRow> & {
        kind: string;
        subjectType: string;
        subjectId: string;
      },
    ) {
      const id = input.id || randomUUID();
      const at = now();
      db.prepare(
        `INSERT INTO assist_suggestions(id,kind,subject_type,subject_id,status,title,body,payload,model_id,run_id,created_at,updated_at)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?)
        ON CONFLICT(id) DO UPDATE SET status=excluded.status,title=excluded.title,body=excluded.body,payload=excluded.payload,model_id=excluded.model_id,run_id=excluded.run_id,updated_at=excluded.updated_at`,
      ).run(
        id,
        input.kind,
        input.subjectType,
        String(input.subjectId),
        input.status || "open",
        input.title || "",
        input.body || "",
        JSON.stringify(input.payload || {}).slice(0, 262_144),
        input.modelId || "",
        input.runId || null,
        at,
        at,
      );
      return this.get(id) as SuggestionRow;
    },
    get(id: string) {
      return hydrate(db.prepare(`${SELECT} WHERE id = ?`).get(id));
    },
    /** Only what is still open, newest first: a dismissed suggestion should never come back on its own. */
    forSubject(subjectType: string, subjectId: string, kind?: string) {
      const rows = kind
        ? db
            .prepare(
              `${SELECT} WHERE subject_type = ? AND subject_id = ? AND kind = ? AND status = 'open' ORDER BY created_at DESC`,
            )
            .all(subjectType, String(subjectId), kind)
        : db
            .prepare(
              `${SELECT} WHERE subject_type = ? AND subject_id = ? AND status = 'open' ORDER BY created_at DESC`,
            )
            .all(subjectType, String(subjectId));
      return rows.map(hydrate) as SuggestionRow[];
    },
    setStatus(id: string, status: SuggestionRow["status"]) {
      db.prepare(
        "UPDATE assist_suggestions SET status = ?, updated_at = ? WHERE id = ?",
      ).run(status, now(), id);
      return this.get(id);
    },
    /** A fresh suggestion replaces the one it supersedes rather than stacking another card on the same subject. */
    supersede(kind: string, subjectType: string, subjectId: string) {
      db.prepare(
        "UPDATE assist_suggestions SET status = 'dismissed', updated_at = ? WHERE kind = ? AND subject_type = ? AND subject_id = ? AND status = 'open'",
      ).run(now(), kind, subjectType, String(subjectId));
    },
  };
}
