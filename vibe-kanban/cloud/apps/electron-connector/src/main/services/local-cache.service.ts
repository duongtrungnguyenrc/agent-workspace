import { DatabaseSync } from 'node:sqlite';
import { createCipheriv, createDecipheriv, randomBytes, randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { isAuditCritical, toTimestamp } from '@vibe-kanban-cloud/contracts';
import type { CommandEnvelope, DeviceEvent, EventKind } from '@vibe-kanban-cloud/contracts';

type CommandRow = {
  command_id: string;
  run_id: string;
  kind: string;
  envelope: Uint8Array;
  state: string;
};

type EventRow = {
  local_sequence: number;
  run_id: string;
  event_id: string;
  kind: string;
  payload: Uint8Array;
  emitted_at: string;
  command_id: string | null;
};

/** Newest first when pruning: output deltas go before anything carrying an outcome or an audit obligation. */
const PRUNE_KEEP_EVENTS = 5_000;

/**
 * The device's durable memory: a command inbox, an event outbox, and how far the cloud has acknowledged.
 *
 * These three tables are what make reconnection safe rather than hopeful. A command is written here *before*
 * it is acknowledged, so a crash between the two redelivers rather than loses it. An event is written here
 * before it is sent, so a dropped socket resends rather than drops it. And because both are keyed by the
 * identifiers the cloud deduplicates on, resending is free.
 *
 * Payloads are encrypted with a key from the operating system credential store. The SQLite file itself is not
 * an encrypted database — `node:sqlite` has no SQLCipher — so what this protects is the contents of prompts and
 * transcripts, not the existence of the rows.
 */
export class LocalCacheService {
  private readonly database: DatabaseSync;

  constructor(
    path: string,
    private readonly key: Buffer,
  ) {
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    this.database = new DatabaseSync(path);
    this.database.exec('PRAGMA journal_mode = WAL');
    this.database.exec('PRAGMA synchronous = NORMAL');
    this.database.exec('PRAGMA busy_timeout = 5000');
    this.migrate();
  }

  private migrate(): void {
    this.database.exec(`
      CREATE TABLE IF NOT EXISTS inbox (
        command_id TEXT PRIMARY KEY,
        run_id TEXT NOT NULL,
        kind TEXT NOT NULL,
        idempotency_key TEXT NOT NULL,
        envelope BLOB NOT NULL,
        state TEXT NOT NULL DEFAULT 'received',
        received_at TEXT NOT NULL,
        settled_at TEXT
      );

      CREATE INDEX IF NOT EXISTS inbox_run_idx ON inbox (run_id);
      CREATE UNIQUE INDEX IF NOT EXISTS inbox_idempotency_idx ON inbox (run_id, idempotency_key);

      CREATE TABLE IF NOT EXISTS outbox (
        local_sequence INTEGER PRIMARY KEY AUTOINCREMENT,
        run_id TEXT NOT NULL,
        event_id TEXT NOT NULL UNIQUE,
        command_id TEXT,
        kind TEXT NOT NULL,
        payload BLOB NOT NULL,
        emitted_at TEXT NOT NULL,
        acknowledged INTEGER NOT NULL DEFAULT 0
      );

      CREATE INDEX IF NOT EXISTS outbox_unsent_idx ON outbox (acknowledged, local_sequence);

      CREATE TABLE IF NOT EXISTS run_acks (
        run_id TEXT PRIMARY KEY,
        acknowledged_sequence INTEGER NOT NULL DEFAULT 0,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS active_runs (
        run_id TEXT PRIMARY KEY,
        started_at TEXT NOT NULL
      );
    `);
  }

  /**
   * Stores a command, and reports whether it is new.
   *
   * `false` means this exact command was already received — the normal outcome of a redelivery after a
   * reconnect. The caller re-acknowledges it and does nothing else, which is precisely how "duplicate delivery
   * never starts the same command twice" is enforced on the device.
   */
  recordCommand(command: CommandEnvelope): boolean {
    const existing = this.database
      .prepare('SELECT command_id FROM inbox WHERE command_id = ?')
      .get(command.commandId) as { command_id: string } | undefined;

    if (existing) {
      return false;
    }

    // The idempotency index catches the other shape of duplicate: the cloud reissuing the same intent under a
    // new command id after a failure it could not confirm.
    const duplicateIntent = this.database
      .prepare('SELECT command_id FROM inbox WHERE run_id = ? AND idempotency_key = ?')
      .get(command.runId, command.idempotencyKey) as { command_id: string } | undefined;

    if (duplicateIntent) {
      return false;
    }

    this.database
      .prepare(
        `INSERT INTO inbox (command_id, run_id, kind, idempotency_key, envelope, received_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(
        command.commandId,
        command.runId,
        command.kind,
        command.idempotencyKey,
        this.seal(command),
        toTimestamp(),
      );

    return true;
  }

  markCommandState(commandId: string, state: 'accepted' | 'rejected' | 'settled'): void {
    this.database
      .prepare(
        `UPDATE inbox
         SET state = ?, settled_at = CASE WHEN ? IN ('rejected', 'settled') THEN ? ELSE settled_at END
         WHERE command_id = ?`,
      )
      .run(state, state, toTimestamp(), commandId);
  }

  knownCommandIds(): string[] {
    return (
      this.database.prepare('SELECT command_id FROM inbox ORDER BY received_at DESC LIMIT 500').all() as Array<{
        command_id: string;
      }>
    ).map((row) => row.command_id);
  }

  unsettledCommands(): CommandEnvelope[] {
    const rows = this.database
      .prepare("SELECT command_id, run_id, kind, envelope, state FROM inbox WHERE settled_at IS NULL")
      .all() as CommandRow[];

    return rows.map((row) => this.open<CommandEnvelope>(row.envelope));
  }

  /**
   * Appends an event to the outbox and returns the local sequence it was given.
   *
   * The sequence comes from SQLite's autoincrement, so it is monotonic across restarts. The cloud assigns its
   * own authoritative sequence on receipt; this one exists so the device can order and resend without needing
   * the cloud to be reachable.
   */
  appendEvent(event: Omit<DeviceEvent, 'localSequence'>): DeviceEvent {
    const result = this.database
      .prepare(
        `INSERT INTO outbox (run_id, event_id, command_id, kind, payload, emitted_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT (event_id) DO NOTHING`,
      )
      .run(
        event.runId,
        event.eventId,
        event.commandId,
        event.kind,
        this.seal(event.payload),
        event.at,
      );

    return { ...event, localSequence: Number(result.lastInsertRowid) } as DeviceEvent;
  }

  unsentEvents(limit = 200): DeviceEvent[] {
    const rows = this.database
      .prepare(
        `SELECT local_sequence, run_id, event_id, command_id, kind, payload, emitted_at
         FROM outbox
         WHERE acknowledged = 0
         ORDER BY local_sequence
         LIMIT ?`,
      )
      .all(limit) as EventRow[];

    return rows.map((row) => ({
      protocolVersion: 1,
      eventId: row.event_id,
      runId: row.run_id,
      commandId: row.command_id,
      localSequence: row.local_sequence,
      at: row.emitted_at,
      kind: row.kind as EventKind,
      payload: this.open(row.payload),
    })) as DeviceEvent[];
  }

  unsentEventCount(): number {
    const row = this.database
      .prepare('SELECT count(*) AS count FROM outbox WHERE acknowledged = 0')
      .get() as { count: number };

    return Number(row.count);
  }

  /**
   * Marks everything for a run acknowledged up to the cloud's sequence.
   *
   * The device keeps its own copy until this is called, which is the whole reason an unacknowledged batch is
   * safe to resend: nothing is dropped on the strength of having sent it, only on the strength of having been
   * told it arrived.
   */
  acknowledgeEvents(runId: string, throughLocalSequence: number): void {
    this.database
      .prepare('UPDATE outbox SET acknowledged = 1 WHERE run_id = ? AND local_sequence <= ?')
      .run(runId, throughLocalSequence);
  }

  recordCloudAcknowledgement(runId: string, cloudSequence: number): void {
    this.database
      .prepare(
        `INSERT INTO run_acks (run_id, acknowledged_sequence, updated_at)
         VALUES (?, ?, ?)
         ON CONFLICT (run_id) DO UPDATE
         SET acknowledged_sequence = max(run_acks.acknowledged_sequence, excluded.acknowledged_sequence),
             updated_at = excluded.updated_at`,
      )
      .run(runId, cloudSequence, toTimestamp());
  }

  acknowledgedSequenceByRun(): Record<string, number> {
    const rows = this.database
      .prepare('SELECT run_id, acknowledged_sequence FROM run_acks')
      .all() as Array<{ run_id: string; acknowledged_sequence: number }>;

    return Object.fromEntries(rows.map((row) => [row.run_id, Number(row.acknowledged_sequence)]));
  }

  markRunActive(runId: string): void {
    this.database
      .prepare('INSERT OR REPLACE INTO active_runs (run_id, started_at) VALUES (?, ?)')
      .run(runId, toTimestamp());
  }

  markRunFinished(runId: string): void {
    this.database.prepare('DELETE FROM active_runs WHERE run_id = ?').run(runId);
  }

  activeRunIds(): string[] {
    return (
      this.database.prepare('SELECT run_id FROM active_runs').all() as Array<{ run_id: string }>
    ).map((row) => row.run_id);
  }

  /**
   * Keeps the cache bounded without losing anything that matters.
   *
   * Only acknowledged events are eligible, and among those the audit-critical kinds are kept regardless of age.
   * A transcript's output deltas are the bulk of the bytes and the least consequential to lose once the cloud
   * has them; a `run.completed` is neither.
   */
  prune(): number {
    const protectedKinds = ['run.status', 'run.error', 'run.completed', 'approval.requested', 'workspace.changed']
      .filter((kind) => isAuditCritical(kind as EventKind))
      .map((kind) => `'${kind}'`)
      .join(', ');

    const result = this.database
      .prepare(
        `DELETE FROM outbox
         WHERE acknowledged = 1
           AND kind NOT IN (${protectedKinds})
           AND local_sequence < (
             SELECT COALESCE(max(local_sequence), 0) - ? FROM outbox
           )`,
      )
      .run(PRUNE_KEEP_EVENTS);

    return Number(result.changes);
  }

  close(): void {
    this.database.close();
  }

  private seal(value: unknown): Uint8Array {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', this.key, iv);
    const ciphertext = Buffer.concat([
      cipher.update(JSON.stringify(value), 'utf8'),
      cipher.final(),
    ]);

    return Buffer.concat([iv, cipher.getAuthTag(), ciphertext]);
  }

  private open<T>(payload: Uint8Array): T {
    const buffer = Buffer.from(payload);
    const decipher = createDecipheriv('aes-256-gcm', this.key, buffer.subarray(0, 12));
    decipher.setAuthTag(buffer.subarray(12, 28));

    return JSON.parse(
      Buffer.concat([decipher.update(buffer.subarray(28)), decipher.final()]).toString('utf8'),
    ) as T;
  }

  static newEventId(): string {
    return randomUUID();
  }
}
