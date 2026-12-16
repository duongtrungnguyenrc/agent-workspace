import type { DatabaseSync } from "node:sqlite";

function transaction<T>(
  db: DatabaseSync,
  mode: "DEFERRED" | "IMMEDIATE",
  action: () => T,
): T {
  db.exec(`BEGIN ${mode}`);
  try {
    const result = action();
    db.exec("COMMIT");
    return result;
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

export function writeTransaction<T>(db: DatabaseSync, action: () => T): T {
  return transaction(db, "IMMEDIATE", action);
}

export function readTransaction<T>(db: DatabaseSync, action: () => T): T {
  return transaction(db, "DEFERRED", action);
}
