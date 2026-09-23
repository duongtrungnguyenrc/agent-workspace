import { Inject, Injectable } from '@nestjs/common';
import { Pool } from 'pg';
import type { ExecutionLeaseState } from '@vibe-kanban-cloud/contracts';
import type { ExecutionLease, ExecutionLeaseRow } from '../types/execution-lease.type';

const LEASE_COLUMNS = `
  id::text,
  run_id::text,
  organization_id::text,
  device_id::text,
  state,
  worker_id,
  expires_at,
  attempts
`;

const mapLeaseRow = (row: ExecutionLeaseRow): ExecutionLease => ({
  id: row.id,
  runId: row.run_id,
  organizationId: row.organization_id,
  deviceId: row.device_id,
  state: row.state,
  workerId: row.worker_id,
  expiresAt: row.expires_at?.toISOString() ?? null,
  attempts: row.attempts,
});

@Injectable()
export class ExecutionLeaseRepository {
  constructor(@Inject(Pool) private readonly pool: Pool) {}

  /**
   * Takes the lease for a run, or returns null because someone else holds it.
   *
   * The partial unique index on live leases does the real work: a second worker's insert fails rather than
   * succeeding alongside the first. Catching the conflict here turns "the database said no" into "you did not
   * win the race", which is the answer the caller actually needs.
   */
  async claim(
    runId: string,
    organizationId: string,
    deviceId: string,
    workerId: string,
    ttlSeconds: number,
  ): Promise<ExecutionLease | null> {
    const result = await this.pool.query<ExecutionLeaseRow>(
      `
        INSERT INTO execution_leases (
          run_id, organization_id, device_id, state, worker_id, claimed_at, heartbeat_at, expires_at, attempts
        )
        VALUES ($1, $2, $3, 'leased', $4, now(), now(), now() + ($5::int * interval '1 second'), 1)
        ON CONFLICT DO NOTHING
        RETURNING ${LEASE_COLUMNS}
      `,
      [runId, organizationId, deviceId, workerId, ttlSeconds],
    );

    const row = result.rows[0];

    return row ? mapLeaseRow(row) : null;
  }

  async heartbeat(leaseId: string, workerId: string, ttlSeconds: number): Promise<boolean> {
    const result = await this.pool.query(
      `
        UPDATE execution_leases
        SET heartbeat_at = now(), expires_at = now() + ($3::int * interval '1 second')
        WHERE id = $1 AND worker_id = $2 AND state IN ('leased', 'running')
      `,
      [leaseId, workerId, ttlSeconds],
    );

    return (result.rowCount ?? 0) > 0;
  }

  async transition(
    leaseId: string,
    from: ExecutionLeaseState,
    to: ExecutionLeaseState,
  ): Promise<boolean> {
    const result = await this.pool.query(
      `
        UPDATE execution_leases
        SET state = $3,
            released_at = CASE
              WHEN $3 IN ('completed', 'failed', 'cancelled', 'expired') THEN now()
              ELSE released_at
            END
        WHERE id = $1 AND state = $2
      `,
      [leaseId, from, to],
    );

    return (result.rowCount ?? 0) > 0;
  }

  async findActiveForRun(runId: string): Promise<ExecutionLease | null> {
    const result = await this.pool.query<ExecutionLeaseRow>(
      `
        SELECT ${LEASE_COLUMNS}
        FROM execution_leases
        WHERE run_id = $1 AND state IN ('pending', 'leased', 'running')
        LIMIT 1
      `,
      [runId],
    );

    const row = result.rows[0];

    return row ? mapLeaseRow(row) : null;
  }

  /**
   * Expires leases whose holder stopped heartbeating. Returning the affected runs lets the caller decide what
   * happens to the work, which is a policy question this repository has no business answering.
   */
  async expireOverdue(): Promise<Array<{ leaseId: string; runId: string }>> {
    const result = await this.pool.query<{ id: string; run_id: string }>(
      `
        UPDATE execution_leases
        SET state = 'expired', released_at = now()
        WHERE state IN ('leased', 'running') AND expires_at <= now()
        RETURNING id::text, run_id::text
      `,
    );

    return result.rows.map((row) => ({ leaseId: row.id, runId: row.run_id }));
  }

  async releaseForDevice(deviceId: string): Promise<string[]> {
    const result = await this.pool.query<{ run_id: string }>(
      `
        UPDATE execution_leases
        SET state = 'expired', released_at = now()
        WHERE device_id = $1 AND state IN ('leased', 'running')
        RETURNING run_id::text
      `,
      [deviceId],
    );

    return result.rows.map((row) => row.run_id);
  }
}
