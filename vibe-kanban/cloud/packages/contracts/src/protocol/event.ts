/**
 * Events: everything a device reports back, in an order the cloud can replay.
 *
 * The kinds below are the same vocabulary `GatewayEvent` uses in the local application, so the existing console
 * renders a cloud-coordinated run without a translation layer. What is new is the envelope: a per-run sequence the
 * device allocates nothing of, plus an `eventId` the cloud deduplicates on when a reconnecting device resends.
 */
import type { CommandId, EventId, Id, RunId, Timestamp } from '../identifiers';
import type { ProtocolError } from '../errors';
import type { PermissionScope } from '../runtime/permissions';
import type { RunState } from '../runtime/state-machines';

export const EVENT_KINDS = [
  'run.status',
  'output.delta',
  'input.requested',
  'approval.requested',
  'tool.activity',
  'workspace.changed',
  'usage.updated',
  'run.error',
  'run.completed',
] as const;

export type EventKind = (typeof EVENT_KINDS)[number];

export type RunStatusPayload = {
  status: RunState;
  reason?: string;
};

export type OutputDeltaPayload = {
  channel: 'answer' | 'reasoning' | 'stdout' | 'stderr';
  delta: string;
};

export type InputRequestedPayload = {
  requestId: Id;
  prompt: string;
  /** When true the console must collect the answer without echoing or persisting it in plain text. */
  sensitive: boolean;
};

export type ApprovalRequestedPayload = {
  requestId: Id;
  summary: string;
  requested: PermissionScope;
};

export type ToolActivityPayload = {
  id: Id;
  name: string;
  status: 'requested' | 'running' | 'completed' | 'failed' | 'cancelled';
  summary: string;
  startedAt?: Timestamp;
  completedAt?: Timestamp;
};

export type WorkspaceChangedPayload = {
  /** Workspace-relative paths. The connector strips the mapped root before it sends them. */
  paths: string[];
};

export type UsagePayload = {
  inputTokens: number;
  outputTokens: number;
  cachedInputTokens: number;
  totalTokens: number;
  estimatedCostUsd?: number;
  final: boolean;
};

export type RunErrorPayload = ProtocolError;

export type RunCompletedPayload = {
  usage: UsagePayload;
  finishReason: string;
};

export type EventPayloadMap = {
  'run.status': RunStatusPayload;
  'output.delta': OutputDeltaPayload;
  'input.requested': InputRequestedPayload;
  'approval.requested': ApprovalRequestedPayload;
  'tool.activity': ToolActivityPayload;
  'workspace.changed': WorkspaceChangedPayload;
  'usage.updated': UsagePayload;
  'run.error': RunErrorPayload;
  'run.completed': RunCompletedPayload;
};

/**
 * An event as the device emits it. The device allocates `localSequence` from its own outbox so it can order and
 * resend without the cloud; the cloud assigns the authoritative per-run `sequence` when it accepts the event.
 */
export type DeviceEvent<Kind extends EventKind = EventKind> = {
  protocolVersion: number;
  eventId: EventId;
  runId: RunId;
  commandId: CommandId | null;
  localSequence: number;
  at: Timestamp;
  kind: Kind;
  payload: EventPayloadMap[Kind];
};

/** An event after the cloud has ordered it. This is what browsers and replays see. */
export type RunEvent<Kind extends EventKind = EventKind> = DeviceEvent<Kind> & {
  sequence: number;
  receivedAt: Timestamp;
};

export const isEventKind = (value: unknown): value is EventKind =>
  typeof value === 'string' && (EVENT_KINDS as readonly string[]).includes(value);

/**
 * Events that must survive local cache pruning: they carry the run's outcome or an audit obligation. Output
 * deltas are the bulk of a transcript and the first thing a bounded cache should drop.
 */
export const isAuditCritical = (kind: EventKind): boolean =>
  kind === 'run.status' ||
  kind === 'run.error' ||
  kind === 'run.completed' ||
  kind === 'approval.requested' ||
  kind === 'workspace.changed';

export const isTerminalEvent = (kind: EventKind): boolean =>
  kind === 'run.completed' || kind === 'run.error';
