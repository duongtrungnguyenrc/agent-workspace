import type { Device, DeviceRow } from '../types/device.type';

export const mapDeviceRow = (row: DeviceRow): Device => ({
  id: row.id,
  organizationId: row.organization_id,
  userId: row.user_id,
  name: row.name,
  platform: row.platform,
  appVersion: row.app_version,
  publicKey: row.public_key,
  capabilities: row.capabilities ?? [],
  state: row.state,
  lastSeenAt: row.last_seen_at?.toISOString() ?? null,
  revokedAt: row.revoked_at?.toISOString() ?? null,
  revokedReason: row.revoked_reason,
  createdAt: row.created_at.toISOString(),
});
