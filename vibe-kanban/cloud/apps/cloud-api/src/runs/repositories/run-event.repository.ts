import { Inject, Injectable } from '@nestjs/common';
import { Pool } from 'pg';
import type { DeviceEvent } from '@vibe-kanban-cloud/contracts';
import { redact } from '@vibe-kanban-cloud/contracts';
import type {
  RunQuestion,
  RunQuestionRow,
  StoredRunEvent,
  StoredRunEventRow,
} from '../types/run.type';
import { mapRunQuestionRow, mapStoredRunEventRow } from '../utils/run.mapper';

const EVENT_COLUMNS = `
  run_id::text,
  sequence,
  event_id::text,
  command_id::text,
  kind,
  payload,
  local_sequence,
  emitted_at,
  received_at
`;

@Injectable()
export class RunEventRepository {
  constructor(@Inject(Pool) private readonly pool: Pool) {}

  /**
   * Appends one event and returns it with the sequence the cloud assigned.
   *
   * Redelivery is the normal case, not the exception: a device that reconnects resends whatever the cloud never
   * acknowledged. So the first thing this does is look for the event by id, and return the sequence it already
   * has. Only a genuinely new event reaches the allocator.
   */
  async append(
    event: DeviceEvent,
    organizationId: string,
  ): Promise<{ stored: StoredRunEvent; duplicate: boolean }> {
    const existing = await this.pool.query<StoredRunEventRow>(
      `
        SELECT ${EVENT_COLUMNS}
        FROM run_events
        WHERE run_id = $1 AND event_id = $2
      `,
      [event.runId, event.eventId],
    );

    if (existing.rows[0]) {
      return { stored: mapStoredRunEventRow(existing.rows[0]), duplicate: true };
    }

    const sequence = await this.allocateSequence(event.runId);
    const inserted = await this.pool.query<StoredRunEventRow>(
      `
        INSERT INTO run_events (
          run_id, sequence, event_id, command_id, organization_id,
          kind, payload, local_sequence, emitted_at
        )
        VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8, $9)
        RETURNING ${EVENT_COLUMNS}
      `,
      [
        event.runId,
        sequence,
        event.eventId,
        event.commandId,
        organizationId,
        event.kind,
        JSON.stringify(redact(event.payload)),
        event.localSequence,
        event.at,
      ],
    );

    return { stored: mapStoredRunEventRow(inserted.rows[0]), duplicate: false };
  }

  /**
   * Hands out the next sequence for a run.
   *
   * The single statement takes a row lock for the rest of the transaction, which is what replaces
   * `MAX(sequence) + 1` and its race. Two appenders serialize on this one row rather than on the events table,
   * and neither can observe the other's number before it is committed. `RETURNING` reads the post-update value,
   * so the number just handed out is always one below it, on both the insert and the conflict path.
   */
  private async allocateSequence(runId: string): Promise<number> {
    const result = await this.pool.query<{ sequence: string }>(
      `
        INSERT INTO run_event_streams (run_id, next_sequence)
        VALUES ($1, 2)
        ON CONFLICT (run_id) DO UPDATE
        SET next_sequence = run_event_streams.next_sequence + 1,
            updated_at = now()
        RETURNING (run_event_streams.next_sequence - 1)::text AS sequence
      `,
      [runId],
    );

    return Number(result.rows[0].sequence);
  }

  async list(runId: string, afterSequence: number, limit: number): Promise<StoredRunEvent[]> {
    const result = await this.pool.query<StoredRunEventRow>(
      `
        SELECT ${EVENT_COLUMNS}
        FROM run_events
        WHERE run_id = $1 AND sequence > $2
        ORDER BY sequence
        LIMIT $3
      `,
      [runId, afterSequence, limit],
    );

    return result.rows.map(mapStoredRunEventRow);
  }

  async acknowledgeThrough(runId: string, sequence: number): Promise<void> {
    await this.pool.query(
      `
        UPDATE run_event_streams
        SET acknowledged_sequence = GREATEST(acknowledged_sequence, $2),
            updated_at = now()
        WHERE run_id = $1
      `,
      [runId, sequence],
    );
  }

  async acknowledgedSequence(runId: string): Promise<number> {
    const result = await this.pool.query<{ acknowledged_sequence: string }>(
      'SELECT acknowledged_sequence FROM run_event_streams WHERE run_id = $1',
      [runId],
    );

    return Number(result.rows[0]?.acknowledged_sequence ?? '0');
  }

  async recordQuestion(
    runId: string,
    organizationId: string,
    requestId: string,
    prompt: string,
    sensitive: boolean,
  ): Promise<void> {
    await this.pool.query(
      `
        INSERT INTO run_questions (run_id, organization_id, request_id, prompt, sensitive)
        VALUES ($1, $2, $3, $4, $5)
        ON CONFLICT (run_id, request_id) DO NOTHING
      `,
      // A sensitive question's text may itself name the secret it is asking for, so it is not stored.
      [runId, organizationId, requestId, sensitive ? '' : prompt, sensitive],
    );
  }

  async answerQuestion(
    runId: string,
    requestId: string,
    answeredBy: string,
    commandId: string,
  ): Promise<boolean> {
    const result = await this.pool.query(
      `
        UPDATE run_questions
        SET answered_at = now(), answered_by = $3, answer_command_id = $4
        WHERE run_id = $1 AND request_id = $2 AND answered_at IS NULL
      `,
      [runId, requestId, answeredBy, commandId],
    );

    return (result.rowCount ?? 0) > 0;
  }

  async listOpenQuestions(runId: string): Promise<RunQuestion[]> {
    const result = await this.pool.query<RunQuestionRow>(
      `
        SELECT id::text, run_id::text, request_id, prompt, sensitive, asked_at, answered_at
        FROM run_questions
        WHERE run_id = $1 AND answered_at IS NULL
        ORDER BY asked_at
      `,
      [runId],
    );

    return result.rows.map(mapRunQuestionRow);
  }
}
