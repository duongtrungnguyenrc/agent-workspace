import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  negotiateSession,
  protocolError,
  PROTOCOL_VERSION,
  toTimestamp,
} from '@vibe-kanban-cloud/contracts';
import { createChallengeNonce, verifyChallenge } from '@vibe-kanban-cloud/contracts/node';
import type {
  CloudWelcome,
  DeviceCapability,
  DeviceHello,
  ProtocolError,
  SessionChallenge,
} from '@vibe-kanban-cloud/contracts';
import { AuditService } from '../../audit/services/audit.service';
import { getProtocolConfig } from '../../config/utils/config-reader.util';
import { DeviceRepository } from '../../devices/repositories/device.repository';
import { RunIngestService } from '../../runs/services/run-ingest.service';
import type { Device } from '../../devices/types/device.type';

/** How long a device has to answer the challenge before the nonce stops being accepted. */
const CHALLENGE_TTL_MS = 30_000;

/**
 * The capabilities this cloud build knows how to dispatch. A device may advertise more; anything outside this
 * list is negotiated away rather than trusted, so a connector cannot talk the cloud into unimplemented work.
 */
const SUPPORTED_CAPABILITIES: readonly DeviceCapability[] = [
  'agent.run.read-only',
  'agent.run.workspace-write',
  'agent.run.full-workspace',
  'agent.input',
  'agent.cancel',
  'agent.resume',
  'local.confirmation',
];

export type HandshakeResult =
  | { ok: true; welcome: CloudWelcome; sessionId: string; capabilities: readonly DeviceCapability[] }
  | { ok: false; error: ProtocolError };

@Injectable()
export class DeviceSessionService {
  private readonly logger = new Logger(DeviceSessionService.name);

  constructor(
    private readonly deviceRepository: DeviceRepository,
    private readonly ingestService: RunIngestService,
    private readonly configService: ConfigService,
    private readonly auditService: AuditService,
  ) {}

  /** Resolves the token a connecting socket presented. Returns null for anything revoked, expired, or unknown. */
  authenticate(token: string): Promise<Device | null> {
    return this.deviceRepository.findDeviceByToken(token);
  }

  issueChallenge(): SessionChallenge & { expiresAtMs: number } {
    const issuedAt = Date.now();

    return {
      nonce: createChallengeNonce(),
      issuedAt: toTimestamp(issuedAt),
      expiresAt: toTimestamp(issuedAt + CHALLENGE_TTL_MS),
      expiresAtMs: issuedAt + CHALLENGE_TTL_MS,
    };
  }

  /**
   * Completes the handshake.
   *
   * The token proved the device holds a credential; the challenge signature proves it still holds the private
   * key it enrolled with. Both are required, because a stolen token alone should not be enough to impersonate a
   * machine, and a copied key alone should not survive revocation.
   */
  async completeHandshake(
    device: Device,
    hello: DeviceHello,
    nonce: string,
    challengeExpiresAtMs: number,
  ): Promise<HandshakeResult> {
    if (hello.deviceId !== device.id) {
      return {
        ok: false,
        error: protocolError('device_unknown', 'the hello names a different device than the credential'),
      };
    }

    if (Date.now() > challengeExpiresAtMs) {
      return { ok: false, error: protocolError('invalid_request', 'the session challenge expired') };
    }

    if (!verifyChallenge(nonce, hello.challengeSignature, device.publicKey)) {
      await this.auditService.record({
        organizationId: device.organizationId,
        actorDeviceId: device.id,
        action: 'device.challenge_failed',
        subjectType: 'device',
        subjectId: device.id,
        outcome: 'denied',
      });

      return {
        ok: false,
        error: protocolError('signature_invalid', 'the device did not prove possession of its enrolled key'),
      };
    }

    const protocol = getProtocolConfig(this.configService);
    const negotiation = negotiateSession(
      {
        protocolVersion: hello.protocolVersion,
        appVersion: hello.appVersion,
        capabilities: hello.capabilities,
      },
      {
        supportedCapabilities: SUPPORTED_CAPABILITIES,
        minimumAppVersion: protocol.minimumConnectorVersion,
      },
    );

    if (!negotiation.ok) {
      return { ok: false, error: negotiation.error };
    }

    const sessionId = await this.deviceRepository.openSession(
      device.id,
      device.organizationId,
      negotiation.session.protocolVersion,
      hello.appVersion,
      [...negotiation.session.capabilities],
    );

    await this.deviceRepository.recordSessionMetadata(device.id, hello.appVersion, [
      ...negotiation.session.capabilities,
    ]);
    await this.deviceRepository.updateState(device.id, 'online');

    const reconciliation = await this.ingestService.reconcileConnection(
      device.id,
      device.organizationId,
      hello.workspaces.map((workspace) => ({
        workspaceId: workspace.workspaceId,
        available: workspace.available,
        branch: workspace.branch,
        remoteFingerprint: workspace.remoteFingerprint,
        capabilities: workspace.capabilities,
      })),
    );

    await this.auditService.record({
      organizationId: device.organizationId,
      actorDeviceId: device.id,
      action: 'device.connected',
      subjectType: 'device',
      subjectId: device.id,
      metadata: {
        appVersion: hello.appVersion,
        capabilities: negotiation.session.capabilities,
        workspaces: hello.workspaces.length,
      },
    });

    this.logger.log(
      `device ${device.id} connected with ${negotiation.session.capabilities.length} capabilities`,
    );

    return {
      ok: true,
      sessionId,
      capabilities: negotiation.session.capabilities,
      welcome: {
        protocolVersion: PROTOCOL_VERSION,
        session: negotiation.session,
        cloudPublicKey: protocol.signingPublicKey,
        serverTime: toTimestamp(),
        expectedActiveRunIds: reconciliation.activeRunIds,
        pendingCommandIds: reconciliation.pendingCommandIds,
        heartbeatIntervalMs: protocol.heartbeatIntervalMs,
      },
    };
  }

  async closeSession(
    device: Pick<Device, 'id' | 'organizationId'>,
    sessionId: string | null,
    reason: string,
  ): Promise<void> {
    if (sessionId) {
      await this.deviceRepository.closeSession(sessionId, reason);
    }

    await this.deviceRepository.updateState(device.id, 'offline');
    await this.ingestService.handleDisconnect(device.id);
    await this.auditService.record({
      organizationId: device.organizationId,
      actorDeviceId: device.id,
      action: 'device.disconnected',
      subjectType: 'device',
      subjectId: device.id,
      metadata: { reason },
    });
  }

  async heartbeat(deviceId: string, sessionId: string | null): Promise<void> {
    await this.deviceRepository.touchLastSeen(deviceId);

    if (sessionId) {
      await this.deviceRepository.heartbeat(sessionId);
    }
  }
}
