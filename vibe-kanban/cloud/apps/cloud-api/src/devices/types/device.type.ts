import type { DeviceCapability, DevicePlatform, DeviceState } from '@vibe-kanban-cloud/contracts';

/**
 * A device as the cloud knows it.
 *
 * Note what is absent: no path, no hostname, no local account. Enough to recognize the machine in a list and to
 * verify what it signs, and nothing that would help someone reconstruct the person's filesystem.
 */
export type Device = {
  id: string;
  organizationId: string;
  userId: string;
  name: string;
  platform: DevicePlatform;
  appVersion: string;
  publicKey: string;
  capabilities: DeviceCapability[];
  state: DeviceState;
  lastSeenAt: string | null;
  revokedAt: string | null;
  revokedReason: string | null;
  createdAt: string;
};

export type DeviceRow = {
  id: string;
  organization_id: string;
  user_id: string;
  name: string;
  platform: DevicePlatform;
  app_version: string;
  public_key: string;
  capabilities: DeviceCapability[];
  state: DeviceState;
  last_seen_at: Date | null;
  revoked_at: Date | null;
  revoked_reason: string | null;
  created_at: Date;
};

export type EnrollDeviceCommand = {
  organizationId: string;
  userId: string;
  name: string;
  platform: DevicePlatform;
  appVersion: string;
  publicKey: string;
  capabilities: DeviceCapability[];
};

/**
 * Returned once, at enrollment. The connector stores `deviceToken` in the operating system credential store and
 * `cloudPublicKey` alongside it; the cloud keeps only a hash of the token and never sees the device's private key.
 */
export type DeviceEnrollment = {
  device: Device;
  deviceToken: string;
  cloudPublicKey: string;
  protocolVersion: number;
  heartbeatIntervalMs: number;
};
