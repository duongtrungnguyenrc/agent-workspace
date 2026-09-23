/**
 * Envelope validation both peers run.
 *
 * The cloud validates what a device sends and the device validates what the cloud sends, against this one
 * implementation. A shared validator is what makes the contract tests meaningful: if the two sides disagree about
 * whether a message is well-formed, the disagreement shows up here at build time rather than at 3am in a run.
 */
import { isId, isTimestamp } from '../identifiers';
import { APPROVAL_MODES, NETWORK_MODES, PERMISSION_MODES } from '../runtime/permissions';
import type { PermissionScope } from '../runtime/permissions';
import { MINIMUM_SUPPORTED_PROTOCOL_VERSION, PROTOCOL_VERSION } from './version';
import { COMMAND_KINDS } from './command';
import type { CommandEnvelope } from './command';
import { EVENT_KINDS } from './event';
import type { DeviceEvent } from './event';

export type ValidationResult<T> = { ok: true; value: T } | { ok: false; errors: string[] };

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const isNonEmptyString = (value: unknown): value is string =>
  typeof value === 'string' && value.length > 0;

const isStringArray = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((entry) => typeof entry === 'string');

const oneOf = <T extends string>(value: unknown, allowed: readonly T[]): value is T =>
  typeof value === 'string' && (allowed as readonly string[]).includes(value);

const validateProtocolVersion = (value: unknown, errors: string[]): void => {
  if (
    !Number.isInteger(value) ||
    (value as number) < MINIMUM_SUPPORTED_PROTOCOL_VERSION ||
    (value as number) > PROTOCOL_VERSION
  ) {
    errors.push('protocolVersion is outside the supported range');
  }
};

const validatePermissionScope = (value: unknown, errors: string[]): void => {
  if (!isRecord(value)) {
    errors.push('permission must be an object');

    return;
  }

  if (!oneOf(value.mode, PERMISSION_MODES)) {
    errors.push('permission.mode is not a known mode');
  }

  if (!oneOf(value.network, NETWORK_MODES)) {
    errors.push('permission.network is not a known mode');
  }

  if (!oneOf(value.approval, APPROVAL_MODES)) {
    errors.push('permission.approval is not a known mode');
  }

  if (typeof value.secrets !== 'boolean') {
    errors.push('permission.secrets must be a boolean');
  }
};

const validateActor = (value: unknown, errors: string[]): void => {
  if (!isRecord(value)) {
    errors.push('actor must be an object');

    return;
  }

  for (const key of ['organizationId', 'projectId', 'userId'] as const) {
    if (!isId(value[key])) {
      errors.push(`actor.${key} must be an identifier`);
    }
  }
};

const validateTarget = (value: unknown, errors: string[]): void => {
  if (!isRecord(value)) {
    errors.push('target must be an object');

    return;
  }

  if (!isId(value.deviceId)) {
    errors.push('target.deviceId must be an identifier');
  }

  if (!isId(value.workspaceId)) {
    errors.push('target.workspaceId must be an identifier');
  }
};

/**
 * Rejects anything that could name a location on the device's filesystem. The connector re-attaches the workspace
 * root itself, so a path in a payload is either a mistake or an attempt to escape the mapping — either way it
 * never gets far enough to be resolved.
 */
const validateWorkspaceRelative = (paths: readonly string[], label: string, errors: string[]): void => {
  for (const path of paths) {
    if (path.startsWith('/') || /^[A-Za-z]:[\\/]/.test(path) || path.startsWith('\\\\')) {
      errors.push(`${label} must not contain an absolute path`);

      return;
    }

    if (path.split(/[\\/]/).includes('..')) {
      errors.push(`${label} must not escape the workspace`);

      return;
    }
  }
};

const validateCommandPayload = (kind: string, payload: unknown, errors: string[]): void => {
  if (!isRecord(payload)) {
    errors.push('payload must be an object');

    return;
  }

  switch (kind) {
    case 'agent.start': {
      if (!oneOf(payload.runtime, ['codex', 'claude-code', 'echo'] as const)) {
        errors.push('payload.runtime is not a supported runtime');
      }

      if (!isNonEmptyString(payload.prompt)) {
        errors.push('payload.prompt must be a non-empty string');
      }

      if (!isStringArray(payload.instructionFiles)) {
        errors.push('payload.instructionFiles must be an array of strings');
      } else {
        validateWorkspaceRelative(payload.instructionFiles, 'payload.instructionFiles', errors);
      }

      if (!isStringArray(payload.skills)) {
        errors.push('payload.skills must be an array of strings');
      }

      break;
    }
    case 'agent.input': {
      if (!isNonEmptyString(payload.requestId)) {
        errors.push('payload.requestId must be a non-empty string');
      }

      if (typeof payload.text !== 'string') {
        errors.push('payload.text must be a string');
      }

      break;
    }
    case 'agent.cancel': {
      if (!isNonEmptyString(payload.reason)) {
        errors.push('payload.reason must be a non-empty string');
      }

      if (typeof payload.force !== 'boolean') {
        errors.push('payload.force must be a boolean');
      }

      break;
    }
    case 'agent.resume': {
      if (!isNonEmptyString(payload.resumeId)) {
        errors.push('payload.resumeId must be a non-empty string');
      }

      break;
    }
    case 'workspace.inspect': {
      if (!isStringArray(payload.include)) {
        errors.push('payload.include must be an array of strings');
      } else {
        validateWorkspaceRelative(payload.include, 'payload.include', errors);
      }

      if (!Number.isInteger(payload.maxBytes) || (payload.maxBytes as number) <= 0) {
        errors.push('payload.maxBytes must be a positive integer');
      }

      break;
    }
    default:
      break;
  }
};

export function validateCommandEnvelope(input: unknown): ValidationResult<CommandEnvelope> {
  const errors: string[] = [];

  if (!isRecord(input)) {
    return { ok: false, errors: ['command must be an object'] };
  }

  validateProtocolVersion(input.protocolVersion, errors);

  if (!isId(input.commandId)) {
    errors.push('commandId must be an identifier');
  }

  if (!isNonEmptyString(input.idempotencyKey)) {
    errors.push('idempotencyKey must be a non-empty string');
  }

  if (!oneOf(input.kind, COMMAND_KINDS)) {
    errors.push('kind is not a known command kind');
  }

  if (!isId(input.runId)) {
    errors.push('runId must be an identifier');
  }

  if (!isTimestamp(input.issuedAt)) {
    errors.push('issuedAt must be an ISO-8601 UTC instant');
  }

  if (!isTimestamp(input.expiresAt)) {
    errors.push('expiresAt must be an ISO-8601 UTC instant');
  }

  if (
    isTimestamp(input.issuedAt) &&
    isTimestamp(input.expiresAt) &&
    Date.parse(input.expiresAt) <= Date.parse(input.issuedAt)
  ) {
    errors.push('expiresAt must be later than issuedAt');
  }

  validateActor(input.actor, errors);
  validateTarget(input.target, errors);
  validatePermissionScope(input.permission, errors);

  if (!isRecord(input.correlation) || !isId(input.correlation.correlationId)) {
    errors.push('correlation.correlationId must be an identifier');
  }

  if (!isNonEmptyString(input.signature)) {
    errors.push('signature must be present');
  }

  if (input.approval !== undefined) {
    if (!isRecord(input.approval)) {
      errors.push('approval must be an object when present');
    } else {
      if (!isId(input.approval.approvalId)) {
        errors.push('approval.approvalId must be an identifier');
      }

      if (!isNonEmptyString(input.approval.planRevision)) {
        errors.push('approval.planRevision must be a non-empty string');
      }
    }
  }

  // A write-capable command without an approval binding is the exact mistake this protocol exists to prevent.
  if (
    isRecord(input.permission) &&
    input.permission.mode !== 'read-only' &&
    input.approval === undefined
  ) {
    errors.push('a command above read-only must carry an approval binding');
  }

  if (typeof input.kind === 'string') {
    validateCommandPayload(input.kind, input.payload, errors);
  }

  return errors.length === 0
    ? { ok: true, value: input as unknown as CommandEnvelope }
    : { ok: false, errors };
}

const validateEventPayload = (kind: string, payload: unknown, errors: string[]): void => {
  if (!isRecord(payload)) {
    errors.push('payload must be an object');

    return;
  }

  if (kind === 'output.delta') {
    if (!oneOf(payload.channel, ['answer', 'reasoning', 'stdout', 'stderr'] as const)) {
      errors.push('payload.channel is not a known channel');
    }

    if (typeof payload.delta !== 'string') {
      errors.push('payload.delta must be a string');
    }
  }

  if (kind === 'workspace.changed') {
    if (!isStringArray(payload.paths)) {
      errors.push('payload.paths must be an array of strings');
    } else {
      validateWorkspaceRelative(payload.paths, 'payload.paths', errors);
    }
  }

  if (kind === 'input.requested' && !isNonEmptyString(payload.requestId)) {
    errors.push('payload.requestId must be a non-empty string');
  }
};

export function validateDeviceEvent(input: unknown): ValidationResult<DeviceEvent> {
  const errors: string[] = [];

  if (!isRecord(input)) {
    return { ok: false, errors: ['event must be an object'] };
  }

  validateProtocolVersion(input.protocolVersion, errors);

  if (!isId(input.eventId)) {
    errors.push('eventId must be an identifier');
  }

  if (!isId(input.runId)) {
    errors.push('runId must be an identifier');
  }

  if (input.commandId !== null && !isId(input.commandId)) {
    errors.push('commandId must be an identifier or null');
  }

  if (!Number.isInteger(input.localSequence) || (input.localSequence as number) < 1) {
    errors.push('localSequence must be a positive integer');
  }

  if (!isTimestamp(input.at)) {
    errors.push('at must be an ISO-8601 UTC instant');
  }

  if (!oneOf(input.kind, EVENT_KINDS)) {
    errors.push('kind is not a known event kind');
  }

  if (typeof input.kind === 'string') {
    validateEventPayload(input.kind, input.payload, errors);
  }

  return errors.length === 0
    ? { ok: true, value: input as unknown as DeviceEvent }
    : { ok: false, errors };
}

export const permissionScopeOrDefault = (value: unknown): PermissionScope | null => {
  const errors: string[] = [];
  validatePermissionScope(value, errors);

  return errors.length === 0 ? (value as PermissionScope) : null;
};
