import {
  commandCanEscalate,
  isCommandExpired,
  protocolError,
  requiresLocalConfirmation,
  validateCommandEnvelope,
} from '@vibe-kanban-cloud/contracts';
import { verifyCommandSignature } from '@vibe-kanban-cloud/contracts/node';
import type { CommandEnvelope, ProtocolError } from '@vibe-kanban-cloud/contracts';
import type { DeviceIdentity, WorkspaceMapping } from '../types/connector.type';
import { CONNECTOR_CAPABILITIES } from '../types/connector.type';
import { capabilityForMode } from '@vibe-kanban-cloud/contracts';

export type ValidationOutcome =
  | { ok: true; command: CommandEnvelope; workspace: WorkspaceMapping; needsConfirmation: boolean }
  | { ok: false; error: ProtocolError };

/**
 * The device's own admission control.
 *
 * Nothing here trusts the cloud. Each check answers a question the device must be able to answer alone: is this
 * message even well-formed, did the cloud I enrolled with actually sign it, is it still valid, is it addressed
 * to me, do I have the workspace, can I do what it asks, and does a person need to say yes first. A command
 * that fails any of them is refused with a reason, and never reaches a child process.
 */
export class CommandValidatorService {
  validate(
    raw: unknown,
    identity: DeviceIdentity,
    workspaces: {
      find(workspaceId: string): WorkspaceMapping | undefined;
      problemWith(mapping: WorkspaceMapping): string | null;
    },
  ): ValidationOutcome {
    const shape = validateCommandEnvelope(raw);

    if (!shape.ok) {
      return { ok: false, error: protocolError('invalid_request', shape.errors.join('; ')) };
    }

    const command = shape.value;

    // Signature first among the semantic checks: every field the later checks read is only meaningful once the
    // envelope is known to be unmodified.
    if (!verifyCommandSignature(command, identity.cloudPublicKey)) {
      return {
        ok: false,
        error: protocolError('signature_invalid', 'the command was not signed by the enrolled cloud'),
      };
    }

    if (isCommandExpired(command)) {
      return {
        ok: false,
        error: protocolError('command_expired', 'the command is past its expiry'),
      };
    }

    if (command.target.deviceId !== identity.deviceId) {
      return {
        ok: false,
        error: protocolError('device_unknown', 'the command is addressed to another device'),
      };
    }

    if (command.actor.organizationId !== identity.organizationId) {
      return {
        ok: false,
        error: protocolError('tenant_mismatch', 'the command belongs to another organization'),
      };
    }

    const workspace = workspaces.find(command.target.workspaceId);

    if (!workspace) {
      return {
        ok: false,
        error: protocolError('workspace_invalid', 'this device has no mapping for that workspace'),
      };
    }

    const problem = workspaces.problemWith(workspace);

    if (problem) {
      return { ok: false, error: protocolError('workspace_unavailable', problem) };
    }

    const required = capabilityForMode(command.permission.mode);

    if (!CONNECTOR_CAPABILITIES.includes(required)) {
      return {
        ok: false,
        error: protocolError(
          'capability_mismatch',
          `this connector does not implement ${command.permission.mode} runs`,
        ),
      };
    }

    // A cloud approval authorizes the work. It does not authorize the machine, so anything that could widen
    // what happens on this disk still stops for a local yes.
    const needsConfirmation =
      commandCanEscalate(command.kind) && requiresLocalConfirmation(command.permission);

    return { ok: true, command, workspace, needsConfirmation };
  }
}
