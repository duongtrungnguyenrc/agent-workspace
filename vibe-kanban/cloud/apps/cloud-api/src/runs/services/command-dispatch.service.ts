import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { randomUUID } from 'node:crypto';
import {
  DEVICE_CHANNELS,
  ProtocolViolation,
  PROTOCOL_VERSION,
  toTimestamp,
  validateCommandEnvelope,
} from '@vibe-kanban-cloud/contracts';
import { signCommand } from '@vibe-kanban-cloud/contracts/node';
import type {
  ApprovalBinding,
  CommandEnvelope,
  CommandKind,
  CommandPayloadMap,
  PermissionScope,
  UnsignedCommandEnvelope,
} from '@vibe-kanban-cloud/contracts';
import { getProtocolConfig } from '../../config/utils/config-reader.util';
import { OutboxRepository } from '../../outbox/repositories/outbox.repository';
import { RunCommandRepository } from '../repositories/run-command.repository';
import type { RunCommandRecord } from '../types/run.type';

export type IssueCommandRequest<Kind extends CommandKind> = {
  kind: Kind;
  runId: string;
  organizationId: string;
  projectId: string;
  userId: string;
  deviceId: string;
  workspaceId: string;
  permission: PermissionScope;
  approval?: ApprovalBinding;
  /** Stable across retries of the same intent, so redelivery cannot start a second process. */
  idempotencyKey: string;
  payload: CommandPayloadMap[Kind];
};

/**
 * Builds, signs, stores, and queues every command the cloud sends.
 *
 * It is the only place that holds the signing key, and the only place a command is created, so there is exactly
 * one code path where "is this command well-formed and properly authorized" has to be true. The command is
 * validated against the shared contract *after* signing — the same check the connector will run — so a command
 * the device would refuse never leaves the building.
 */
@Injectable()
export class CommandDispatchService {
  private readonly logger = new Logger(CommandDispatchService.name);

  constructor(
    private readonly runCommandRepository: RunCommandRepository,
    private readonly outboxRepository: OutboxRepository,
    private readonly configService: ConfigService,
  ) {}

  async issue<Kind extends CommandKind>(
    request: IssueCommandRequest<Kind>,
  ): Promise<{ command: RunCommandRecord; created: boolean }> {
    const protocol = getProtocolConfig(this.configService);

    if (!protocol.signingPrivateKey) {
      throw new ProtocolViolation(
        'internal_error',
        'the cloud has no command signing key configured',
      );
    }

    const issuedAt = new Date();
    const unsigned: UnsignedCommandEnvelope<Kind> = {
      protocolVersion: PROTOCOL_VERSION,
      commandId: randomUUID(),
      idempotencyKey: request.idempotencyKey,
      kind: request.kind,
      runId: request.runId,
      issuedAt: toTimestamp(issuedAt),
      expiresAt: toTimestamp(issuedAt.getTime() + protocol.commandTtlSeconds * 1_000),
      actor: {
        organizationId: request.organizationId,
        projectId: request.projectId,
        userId: request.userId,
      },
      target: { deviceId: request.deviceId, workspaceId: request.workspaceId },
      permission: request.permission,
      ...(request.approval ? { approval: request.approval } : {}),
      correlation: { correlationId: randomUUID() },
      payload: request.payload,
    };

    const envelope = signCommand(unsigned, protocol.signingPrivateKey);
    const validation = validateCommandEnvelope(envelope);

    if (!validation.ok) {
      // Reaching here means the cloud tried to build something the protocol forbids. That is a defect in this
      // service, not bad input, so it fails loudly rather than being sent for the device to reject.
      throw new ProtocolViolation('invalid_request', validation.errors.join('; '));
    }

    const stored = await this.runCommandRepository.createOrGet(
      envelope,
      request.organizationId,
    );

    // A repeat of an intent already issued reuses the stored envelope, signature and all: the device must see
    // the identical bytes, or it would treat the redelivery as a second, different command.
    const outboundEnvelope = stored.created
      ? envelope
      : (stored.command.envelope as unknown as CommandEnvelope);

    await this.outboxRepository.enqueue({
      organizationId: request.organizationId,
      targetKind: 'device',
      targetDeviceId: request.deviceId,
      channel: DEVICE_CHANNELS.command,
      payload: { command: outboundEnvelope as unknown as Record<string, unknown> },
    });

    this.logger.log(
      `queued ${request.kind} for run ${request.runId} on device ${request.deviceId}`,
    );

    return stored;
  }

  /**
   * Re-queues an already-stored command, byte for byte.
   *
   * Used after a reconnect. Nothing is rebuilt or re-signed, because a command the device half-received must
   * arrive as the same command, not as a new one that happens to mean the same thing.
   */
  async redeliver(command: RunCommandRecord): Promise<void> {
    await this.outboxRepository.enqueue({
      organizationId: command.organizationId,
      targetKind: 'device',
      targetDeviceId: command.deviceId,
      channel: DEVICE_CHANNELS.command,
      payload: { command: command.envelope },
    });
  }
}
