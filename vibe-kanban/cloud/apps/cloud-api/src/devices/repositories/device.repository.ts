import { Inject, Injectable } from '@nestjs/common';
import { createHash, randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import type { DeviceCapability, DeviceState } from '@vibe-kanban-cloud/contracts';
import type { Device, DeviceRow, EnrollDeviceCommand } from '../types/device.type';
import { mapDeviceRow } from '../utils/device.mapper';

const COLUMN_NAMES = [
  'id::text',
  'organization_id::text',
  'user_id::text',
  'name',
  'platform',
  'app_version',
  'public_key',
  'capabilities',
  'state',
  'last_seen_at',
  'revoked_at',
  'revoked_reason',
  'created_at',
] as const;

const DEVICE_COLUMNS = COLUMN_NAMES.join(', ');

/** The same column list qualified for a join, where `id` alone would be ambiguous. */
const qualifiedDeviceColumns = (table: string): string =>
  COLUMN_NAMES.map((column) => `${table}.${column}`).join(', ');

const hashToken = (token: string): string =>
  createHash('sha256').update(token).digest('hex');

@Injectable()
export class DeviceRepository {
  constructor(@Inject(Pool) private readonly pool: Pool) {}

  async enroll(command: EnrollDeviceCommand): Promise<Device> {
    const result = await this.pool.query<DeviceRow>(
      `
        INSERT INTO devices (
          organization_id, user_id, name, platform, app_version, public_key, capabilities
        )
        VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb)
        RETURNING ${DEVICE_COLUMNS}
      `,
      [
        command.organizationId,
        command.userId,
        command.name,
        command.platform,
        command.appVersion,
        command.publicKey,
        JSON.stringify(command.capabilities),
      ],
    );

    return mapDeviceRow(result.rows[0]);
  }

  async issueCredential(deviceId: string): Promise<string> {
    const token = `${randomUUID()}.${randomUUID()}`;

    await this.pool.query(
      'INSERT INTO device_credentials (device_id, token_hash) VALUES ($1, $2)',
      [deviceId, hashToken(token)],
    );

    return token;
  }

  /**
   * Resolves a presented token to a device, refusing in SQL anything revoked at either level.
   *
   * Both checks matter and they are different: revoking the credential cuts off one stolen token, revoking the
   * device cuts off the machine however many tokens it holds.
   */
  async findDeviceByToken(token: string): Promise<Device | null> {
    const result = await this.pool.query<DeviceRow>(
      `
        SELECT ${qualifiedDeviceColumns('devices')}
        FROM device_credentials
        INNER JOIN devices ON devices.id = device_credentials.device_id
        WHERE device_credentials.token_hash = $1
          AND device_credentials.revoked_at IS NULL
          AND (device_credentials.expires_at IS NULL OR device_credentials.expires_at > now())
          AND devices.revoked_at IS NULL
        LIMIT 1
      `,
      [hashToken(token)],
    );

    const row = result.rows[0];

    return row ? mapDeviceRow(row) : null;
  }

  async list(organizationId: string): Promise<Device[]> {
    const result = await this.pool.query<DeviceRow>(
      `
        SELECT ${DEVICE_COLUMNS}
        FROM devices
        WHERE organization_id = $1
        ORDER BY created_at DESC
      `,
      [organizationId],
    );

    return result.rows.map(mapDeviceRow);
  }

  async findById(organizationId: string, deviceId: string): Promise<Device | null> {
    const result = await this.pool.query<DeviceRow>(
      `
        SELECT ${DEVICE_COLUMNS}
        FROM devices
        WHERE organization_id = $1 AND id = $2
      `,
      [organizationId, deviceId],
    );

    const row = result.rows[0];

    return row ? mapDeviceRow(row) : null;
  }

  async updateState(deviceId: string, state: DeviceState): Promise<void> {
    await this.pool.query(
      `
        UPDATE devices
        SET state = $2,
            last_seen_at = CASE WHEN $2 = 'online' THEN now() ELSE last_seen_at END,
            updated_at = now()
        WHERE id = $1 AND revoked_at IS NULL
      `,
      [deviceId, state],
    );
  }

  async touchLastSeen(deviceId: string): Promise<void> {
    await this.pool.query(
      'UPDATE devices SET last_seen_at = now(), updated_at = now() WHERE id = $1',
      [deviceId],
    );
  }

  async recordSessionMetadata(
    deviceId: string,
    appVersion: string,
    capabilities: DeviceCapability[],
  ): Promise<void> {
    await this.pool.query(
      `
        UPDATE devices
        SET app_version = $2, capabilities = $3::jsonb, updated_at = now()
        WHERE id = $1
      `,
      [deviceId, appVersion, JSON.stringify(capabilities)],
    );
  }

  /** Revocation is one statement so a device cannot slip a command in between "mark revoked" and "kill tokens". */
  async revoke(
    organizationId: string,
    deviceId: string,
    reason: string,
  ): Promise<Device | null> {
    const result = await this.pool.query<DeviceRow>(
      `
        WITH revoked_device AS (
          UPDATE devices
          SET state = 'revoked', revoked_at = now(), revoked_reason = $3, updated_at = now()
          WHERE organization_id = $1 AND id = $2 AND revoked_at IS NULL
          RETURNING ${DEVICE_COLUMNS}
        ), revoked_credentials AS (
          UPDATE device_credentials
          SET revoked_at = now()
          WHERE device_id = (SELECT id FROM revoked_device) AND revoked_at IS NULL
          RETURNING 1
        )
        SELECT * FROM revoked_device
      `,
      [organizationId, deviceId, reason],
    );

    const row = result.rows[0];

    return row ? mapDeviceRow(row) : null;
  }

  async openSession(
    deviceId: string,
    organizationId: string,
    protocolVersion: number,
    appVersion: string,
    capabilities: DeviceCapability[],
  ): Promise<string> {
    const result = await this.pool.query<{ id: string }>(
      `
        INSERT INTO device_sessions (
          device_id, organization_id, protocol_version, app_version, negotiated_capabilities
        )
        VALUES ($1, $2, $3, $4, $5::jsonb)
        RETURNING id::text
      `,
      [deviceId, organizationId, protocolVersion, appVersion, JSON.stringify(capabilities)],
    );

    return result.rows[0].id;
  }

  async closeSession(sessionId: string, reason: string): Promise<void> {
    await this.pool.query(
      `
        UPDATE device_sessions
        SET disconnected_at = now(), disconnect_reason = $2
        WHERE id = $1 AND disconnected_at IS NULL
      `,
      [sessionId, reason.slice(0, 200)],
    );
  }

  async heartbeat(sessionId: string): Promise<void> {
    await this.pool.query(
      'UPDATE device_sessions SET last_heartbeat_at = now() WHERE id = $1 AND disconnected_at IS NULL',
      [sessionId],
    );
  }
}
