import { Injectable, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Transactional } from '@nestplatform/transactional';
import { ProtocolViolation, PROTOCOL_VERSION } from '@vibe-kanban-cloud/contracts';
import { AuditService } from '../../audit/services/audit.service';
import { getProtocolConfig } from '../../config/utils/config-reader.util';
import { DeviceRepository } from '../repositories/device.repository';
import type { Device, DeviceEnrollment, EnrollDeviceCommand } from '../types/device.type';

@Injectable()
export class DeviceService {
  constructor(
    private readonly deviceRepository: DeviceRepository,
    private readonly configService: ConfigService,
    private readonly auditService: AuditService,
  ) {}

  /**
   * Enrollment: the device supplies a public key it generated locally, and receives a token plus the cloud's
   * public key. Both halves of the trust relationship are established in one transaction, so a device row can
   * never exist without a credential to use it.
   */
  @Transactional()
  async enroll(command: EnrollDeviceCommand): Promise<DeviceEnrollment> {
    const protocol = getProtocolConfig(this.configService);

    if (!protocol.signingPublicKey) {
      throw new ProtocolViolation(
        'internal_error',
        'the cloud has no command signing key configured',
      );
    }

    const device = await this.deviceRepository.enroll(command);
    const deviceToken = await this.deviceRepository.issueCredential(device.id);

    await this.auditService.record({
      organizationId: command.organizationId,
      actorUserId: command.userId,
      actorDeviceId: device.id,
      action: 'device.enrolled',
      subjectType: 'device',
      subjectId: device.id,
      metadata: {
        platform: command.platform,
        appVersion: command.appVersion,
        capabilities: command.capabilities,
      },
    });

    return {
      device,
      deviceToken,
      cloudPublicKey: protocol.signingPublicKey,
      protocolVersion: PROTOCOL_VERSION,
      heartbeatIntervalMs: protocol.heartbeatIntervalMs,
    };
  }

  list(organizationId: string): Promise<Device[]> {
    return this.deviceRepository.list(organizationId);
  }

  async get(organizationId: string, deviceId: string): Promise<Device> {
    const device = await this.deviceRepository.findById(organizationId, deviceId);

    if (!device) {
      throw new NotFoundException('Device not found');
    }

    return device;
  }

  @Transactional()
  async revoke(
    organizationId: string,
    deviceId: string,
    reason: string,
    actorUserId: string,
  ): Promise<Device> {
    const device = await this.deviceRepository.revoke(organizationId, deviceId, reason);

    if (!device) {
      throw new NotFoundException('Device not found, or already revoked');
    }

    await this.auditService.record({
      organizationId,
      actorUserId,
      actorDeviceId: deviceId,
      action: 'device.revoked',
      subjectType: 'device',
      subjectId: deviceId,
      metadata: { reason },
    });

    return device;
  }

  /** Issues a fresh credential and retires the old ones, without disturbing the device's enrolled keypair. */
  @Transactional()
  async rotateCredential(
    organizationId: string,
    deviceId: string,
    actorUserId: string,
  ): Promise<{ deviceToken: string }> {
    const device = await this.get(organizationId, deviceId);

    if (device.revokedAt) {
      throw new ProtocolViolation('device_revoked', 'a revoked device cannot be issued a credential');
    }

    const deviceToken = await this.deviceRepository.issueCredential(device.id);

    await this.auditService.record({
      organizationId,
      actorUserId,
      actorDeviceId: deviceId,
      action: 'device.credential_rotated',
      subjectType: 'device',
      subjectId: deviceId,
    });

    return { deviceToken };
  }
}
