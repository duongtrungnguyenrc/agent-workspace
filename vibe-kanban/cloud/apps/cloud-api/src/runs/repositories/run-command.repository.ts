import { Inject, Injectable } from '@nestjs/common';
import { Pool } from 'pg';
import type { CommandEnvelope, CommandState } from '@vibe-kanban-cloud/contracts';
import { canTransitionCommand } from '@vibe-kanban-cloud/contracts';
import type { RunCommandRecord, RunCommandRow } from '../types/run.type';
import { mapRunCommandRow } from '../utils/run.mapper';

const COMMAND_COLUMNS = `
  id::text,
  run_id::text,
  organization_id::text,
  device_id::text,
  workspace_id::text,
  kind,
  idempotency_key,
  state,
  envelope,
  issued_at,
  expires_at,
  attempts,
  rejection_reason
`;

@Injectable()
export class RunCommandRepository {
  constructor(@Inject(Pool) private readonly pool: Pool) {}

  /**
   * Persists a signed command, or returns the one already stored under the same idempotency key.
   *
   * The stored envelope is the exact bytes the device will see. Returning the original on a repeat is what makes
   * "issue this command again" safe: the device recognizes the same `commandId` and signature and does not start
   * a second process.
   */
  async createOrGet(
    envelope: CommandEnvelope,
    organizationId: string,
  ): Promise<{ command: RunCommandRecord; created: boolean }> {
    const inserted = await this.pool.query<RunCommandRow>(
      `
        INSERT INTO run_commands (
          id, run_id, organization_id, device_id, workspace_id,
          kind, idempotency_key, permission, approval_id, envelope, issued_at, expires_at
        )
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9, $10::jsonb, $11, $12)
        ON CONFLICT (run_id, idempotency_key) DO NOTHING
        RETURNING ${COMMAND_COLUMNS}
      `,
      [
        envelope.commandId,
        envelope.runId,
        organizationId,
        envelope.target.deviceId,
        envelope.target.workspaceId,
        envelope.kind,
        envelope.idempotencyKey,
        JSON.stringify(envelope.permission),
        envelope.approval?.approvalId ?? null,
        JSON.stringify(envelope),
        envelope.issuedAt,
        envelope.expiresAt,
      ],
    );

    if (inserted.rows[0]) {
      return { command: mapRunCommandRow(inserted.rows[0]), created: true };
    }

    const existing = await this.pool.query<RunCommandRow>(
      `
        SELECT ${COMMAND_COLUMNS}
        FROM run_commands
        WHERE run_id = $1 AND idempotency_key = $2
      `,
      [envelope.runId, envelope.idempotencyKey],
    );

    return { command: mapRunCommandRow(existing.rows[0]), created: false };
  }

  async findById(commandId: string): Promise<RunCommandRecord | null> {
    const result = await this.pool.query<RunCommandRow>(
      `
        SELECT ${COMMAND_COLUMNS}
        FROM run_commands
        WHERE id = $1
      `,
      [commandId],
    );

    const row = result.rows[0];

    return row ? mapRunCommandRow(row) : null;
  }

  /**
   * Commands this device has not settled. Sent after a reconnect handshake so work issued while the device was
   * away is delivered rather than lost, and so the device can recognize anything it already holds.
   */
  async listUndelivered(deviceId: string): Promise<RunCommandRecord[]> {
    const result = await this.pool.query<RunCommandRow>(
      `
        SELECT ${COMMAND_COLUMNS}
        FROM run_commands
        WHERE device_id = $1
          AND state IN ('pending', 'dispatched', 'received')
          AND expires_at > now()
        ORDER BY issued_at
      `,
      [deviceId],
    );

    return result.rows.map(mapRunCommandRow);
  }

  async transition(
    commandId: string,
    from: CommandState,
    to: CommandState,
    reason?: string,
  ): Promise<RunCommandRecord | null> {
    if (!canTransitionCommand(from, to)) {
      return null;
    }

    const result = await this.pool.query<RunCommandRow>(
      `
        UPDATE run_commands
        SET state = $3,
            rejection_reason = COALESCE($4, rejection_reason),
            dispatched_at = CASE WHEN $3 = 'dispatched' THEN now() ELSE dispatched_at END,
            received_at = CASE WHEN $3 = 'received' THEN now() ELSE received_at END,
            accepted_at = CASE WHEN $3 = 'accepted' THEN now() ELSE accepted_at END,
            settled_at = CASE
              WHEN $3 IN ('completed', 'failed', 'cancelled', 'rejected', 'expired') THEN now()
              ELSE settled_at
            END,
            attempts = CASE WHEN $3 = 'dispatched' THEN attempts + 1 ELSE attempts END
        WHERE id = $1 AND state = $2
        RETURNING ${COMMAND_COLUMNS}
      `,
      [commandId, from, to, reason ?? null],
    );

    const row = result.rows[0];

    return row ? mapRunCommandRow(row) : null;
  }

  /** Expires everything past its window in one statement, so a swept command cannot be accepted mid-sweep. */
  async expireOverdue(): Promise<number> {
    const result = await this.pool.query(
      `
        UPDATE run_commands
        SET state = 'expired', settled_at = now()
        WHERE state IN ('pending', 'dispatched', 'received')
          AND expires_at <= now()
      `,
    );

    return result.rowCount ?? 0;
  }
}
