import { randomUUID } from "node:crypto";
import {
  assertTransition,
  canTransitionExecutionLease,
} from "../state-machines.ts";

const now = () => new Date().toISOString();

function leaseRow(row: any) {
  return row
    ? {
        id: row.id,
        runId: row.run_id,
        ticketId: row.ticket_id,
        role: row.role,
        specialistKey: row.specialist_key,
        parentLeaseId: row.parent_lease_id,
        state: row.state,
        idempotencyKey: row.idempotency_key,
        attempt: row.attempt,
        priority: row.priority,
        leasedBy: row.leased_by,
        leaseExpiresAt: row.lease_expires_at,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
        completedAt: row.completed_at,
      }
    : null;
}

export function createDispatchRepository(db: any) {
  const get = (id: string) =>
    leaseRow(
      db.prepare("SELECT * FROM gateway_execution_leases WHERE id=?").get(id),
    );
  return {
    get,
    byKey(key: string) {
      return leaseRow(
        db
          .prepare(
            "SELECT * FROM gateway_execution_leases WHERE idempotency_key=?",
          )
          .get(key),
      );
    },
    forTicket(ticketId: number) {
      return db
        .prepare(
          "SELECT * FROM gateway_execution_leases WHERE ticket_id=? ORDER BY created_at",
        )
        .all(ticketId)
        .map(leaseRow);
    },
    create(input: any) {
      const id = input.id || randomUUID();
      const at = now();
      db.prepare(
        "INSERT INTO gateway_execution_leases(id,run_id,ticket_id,role,specialist_key,parent_lease_id,state,idempotency_key,attempt,priority,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)",
      ).run(
        id,
        input.runId,
        input.ticketId,
        input.role,
        input.specialistKey || null,
        input.parentLeaseId || null,
        "pending",
        input.idempotencyKey,
        input.attempt || 1,
        input.priority || 0,
        at,
        at,
      );
      return get(id);
    },
    transition(id: string, state: string, extra: any = {}) {
      const current = get(id);
      if (!current) throw new Error("execution lease not found");
      if (current.state === state) return current;
      assertTransition(
        "execution lease",
        current.state,
        state,
        canTransitionExecutionLease as any,
      );
      const at = now();
      db.prepare(
        "UPDATE gateway_execution_leases SET state=?,leased_by=COALESCE(?,leased_by),lease_expires_at=?,updated_at=?,completed_at=CASE WHEN ? IN ('completed','failed','cancelled') THEN ? ELSE completed_at END WHERE id=?",
      ).run(
        state,
        extra.leasedBy || null,
        extra.leaseExpiresAt || null,
        at,
        state,
        at,
        id,
      );
      return get(id);
    },
    claim(limit: number, workerId: string, leaseMs: number) {
      const claimed: any[] = [];
      db.exec("BEGIN IMMEDIATE");
      try {
        const available = Math.max(
          0,
          limit -
            Number(
              (
                db
                  .prepare(
                    "SELECT COUNT(*) AS count FROM gateway_execution_leases WHERE state IN ('leased','running')",
                  )
                  .get() as any
              ).count,
            ),
        );
        if (available) {
          const rows = db
            .prepare(
              `SELECT lease.* FROM gateway_execution_leases lease
            WHERE lease.state='pending' AND (lease.role!='aggregation' OR (
              (SELECT state FROM gateway_execution_leases parent WHERE parent.id=lease.parent_lease_id)='completed'
              AND NOT EXISTS (
                SELECT 1 FROM gateway_execution_leases child
                WHERE child.parent_lease_id=lease.parent_lease_id AND child.role='specialist'
                  AND child.attempt=(SELECT MAX(newest.attempt) FROM gateway_execution_leases newest WHERE newest.parent_lease_id=child.parent_lease_id AND newest.role='specialist' AND newest.specialist_key=child.specialist_key)
                  AND child.state!='completed'
              )
            )) ORDER BY lease.priority DESC, lease.created_at LIMIT ?`,
            )
            .all(available) as any[];
          const expires = new Date(Date.now() + leaseMs).toISOString();
          for (const row of rows) {
            db.prepare(
              "UPDATE gateway_execution_leases SET state='leased',leased_by=?,lease_expires_at=?,updated_at=? WHERE id=? AND state='pending'",
            ).run(workerId, expires, now(), row.id);
            const value = get(row.id);
            if (value?.state === "leased") claimed.push(value);
          }
        }
        db.exec("COMMIT");
        return claimed;
      } catch (error) {
        try {
          db.exec("ROLLBACK");
        } catch {}
        throw error;
      }
    },
    reconcileRuns() {
      const rows = db
        .prepare(
          "SELECT lease.id,lease.state,run.status FROM gateway_execution_leases lease JOIN gateway_runs run ON run.id=lease.run_id WHERE lease.state IN ('leased','running')",
        )
        .all() as any[];
      for (const row of rows) {
        if (["completed", "failed", "cancelled"].includes(row.status))
          this.transition(row.id, row.status);
        else if (["interrupted", "orphaned"].includes(row.status))
          this.transition(row.id, "expired");
      }
    },
    expire() {
      const rows = db
        .prepare(
          "SELECT id FROM gateway_execution_leases WHERE state='leased' AND lease_expires_at IS NOT NULL AND lease_expires_at<?",
        )
        .all(now()) as any[];
      for (const row of rows) {
        this.transition(row.id, "expired");
        this.transition(row.id, "pending");
      }
      return rows.length;
    },
    staleRunning() {
      return db
        .prepare(
          "SELECT id FROM gateway_execution_leases WHERE state='running' AND lease_expires_at IS NOT NULL AND lease_expires_at<?",
        )
        .all(now())
        .map((row: any) => get(row.id));
    },
    heartbeatRun(runId: string, leaseMs: number) {
      const at = now();
      const expires = new Date(Date.now() + leaseMs).toISOString();
      db.prepare(
        "UPDATE gateway_execution_leases SET lease_expires_at=?,updated_at=? WHERE run_id=? AND state='running'",
      ).run(expires, at, runId);
    },
    reparentDependents(fromId: string, toId: string) {
      db.prepare(
        "UPDATE gateway_execution_leases SET parent_lease_id=?,updated_at=? WHERE parent_lease_id=?",
      ).run(toId, now(), fromId);
    },
    retryState(runId: string) {
      return db
        .prepare(
          `WITH RECURSIVE ancestors(id,retry_of) AS (SELECT id,retry_of FROM gateway_runs WHERE id=? UNION ALL SELECT run.id,run.retry_of FROM gateway_runs run JOIN ancestors child ON child.retry_of=run.id),root(id) AS (SELECT id FROM ancestors WHERE retry_of IS NULL LIMIT 1),lineage(id) AS (SELECT id FROM root UNION ALL SELECT run.id FROM gateway_runs run JOIN lineage parent ON run.retry_of=parent.id) SELECT COUNT(*)-1 AS retries,COALESCE(MAX(lease.attempt),1) AS maxAttempt FROM lineage JOIN gateway_execution_leases lease ON lease.run_id=lineage.id`,
        )
        .get(runId);
    },
  };
}
