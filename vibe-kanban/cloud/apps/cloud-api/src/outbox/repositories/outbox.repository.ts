import { Inject, Injectable } from '@nestjs/common';
import { Pool } from 'pg';
import { redact } from '@vibe-kanban-cloud/contracts';
import type {
  EnqueueOutboxCommand,
  OutboxMessage,
  OutboxMessageRow,
} from '../types/outbox-message.type';

const MESSAGE_COLUMNS = `
  id::text,
  organization_id::text,
  target_kind,
  target_device_id::text,
  room,
  channel,
  payload,
  attempts
`;

@Injectable()
export class OutboxRepository {
  constructor(@Inject(Pool) private readonly pool: Pool) {}

  /**
   * Called from inside a service transaction. Because the injected pool is proxied onto the transaction's client
   * by the transactional adapter, this insert commits or rolls back with everything around it, with no explicit
   * client handling here.
   */
  async enqueue(command: EnqueueOutboxCommand): Promise<void> {
    await this.pool.query(
      `
        INSERT INTO outbox_messages (
          organization_id, target_kind, target_device_id, room, channel, payload
        )
        VALUES ($1, $2, $3, $4, $5, $6::jsonb)
      `,
      [
        command.organizationId,
        command.targetKind,
        command.targetDeviceId ?? null,
        command.room ?? null,
        command.channel,
        JSON.stringify(redact(command.payload)),
      ],
    );
  }

  /**
   * Claims a batch for one dispatcher.
   *
   * `FOR UPDATE SKIP LOCKED` is what lets several replicas drain the same table without coordinating: each takes
   * rows nobody else is holding, and a replica that dies mid-batch simply leaves its rows to the next sweep.
   *
   * `deviceIds` narrows the claim to devices this replica actually holds a socket for. A message for a device
   * connected elsewhere is left alone rather than claimed and dropped.
   */
  async claim(
    workerId: string,
    limit: number,
    deviceIds: string[],
  ): Promise<OutboxMessage[]> {
    const result = await this.pool.query<OutboxMessageRow>(
      `
        WITH claimed AS (
          SELECT id
          FROM outbox_messages
          WHERE dispatched_at IS NULL
            AND available_at <= now()
            AND (
              target_kind = 'room'
              OR target_device_id = ANY($3::uuid[])
            )
          ORDER BY id
          FOR UPDATE SKIP LOCKED
          LIMIT $2
        )
        UPDATE outbox_messages
        SET claimed_by = $1, claimed_at = now(), attempts = attempts + 1
        WHERE id IN (SELECT id FROM claimed)
        RETURNING ${MESSAGE_COLUMNS}
      `,
      [workerId, limit, deviceIds],
    );

    return result.rows.map((row) => ({
      id: row.id,
      organizationId: row.organization_id,
      targetKind: row.target_kind,
      targetDeviceId: row.target_device_id,
      room: row.room,
      channel: row.channel,
      payload: row.payload,
      attempts: row.attempts,
    }));
  }

  async markDispatched(ids: string[]): Promise<void> {
    if (ids.length === 0) {
      return;
    }

    await this.pool.query(
      'UPDATE outbox_messages SET dispatched_at = now(), last_error = NULL WHERE id = ANY($1::bigint[])',
      [ids],
    );
  }

  /**
   * Returns a failed message to the queue with a backoff that grows with each attempt, so a message the
   * dispatcher cannot deliver does not spin the loop.
   */
  async release(id: string, error: string, backoffSeconds: number): Promise<void> {
    await this.pool.query(
      `
        UPDATE outbox_messages
        SET claimed_by = NULL,
            claimed_at = NULL,
            last_error = $2,
            available_at = now() + ($3::int * interval '1 second')
        WHERE id = $1
      `,
      [id, error.slice(0, 500), backoffSeconds],
    );
  }

  /**
   * Reclaims rows whose dispatcher vanished. Without this, a replica that crashes between claiming and
   * dispatching would strand its batch until someone noticed.
   */
  async reclaimStale(olderThanSeconds: number): Promise<number> {
    const result = await this.pool.query(
      `
        UPDATE outbox_messages
        SET claimed_by = NULL, claimed_at = NULL
        WHERE dispatched_at IS NULL
          AND claimed_at IS NOT NULL
          AND claimed_at < now() - ($1::int * interval '1 second')
      `,
      [olderThanSeconds],
    );

    return result.rowCount ?? 0;
  }
}
