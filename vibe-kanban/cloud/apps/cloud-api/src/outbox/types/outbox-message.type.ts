/**
 * A message that has been decided but not yet delivered.
 *
 * Writing one is part of the transaction that caused it. That single property is what makes the system safe to
 * restart: a committed state change always has a message waiting to announce it, and a rolled-back one never
 * leaves a message behind to announce something that did not happen.
 */
export type OutboxTargetKind = 'device' | 'room';

export type EnqueueOutboxCommand = {
  organizationId: string | null;
  targetKind: OutboxTargetKind;
  targetDeviceId?: string | null;
  room?: string | null;
  channel: string;
  payload: Record<string, unknown>;
};

export type OutboxMessage = {
  id: string;
  organizationId: string | null;
  targetKind: OutboxTargetKind;
  targetDeviceId: string | null;
  room: string | null;
  channel: string;
  payload: Record<string, unknown>;
  attempts: number;
};

export type OutboxMessageRow = {
  id: string;
  organization_id: string | null;
  target_kind: OutboxTargetKind;
  target_device_id: string | null;
  room: string | null;
  channel: string;
  payload: Record<string, unknown>;
  attempts: number;
};
