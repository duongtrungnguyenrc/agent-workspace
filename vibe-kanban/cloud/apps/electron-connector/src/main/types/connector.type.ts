import type { DeviceCapability, DevicePlatform } from '@vibe-kanban-cloud/contracts';

/**
 * What this device is, kept only on this device.
 *
 * `privateKey` never leaves the machine and never enters a log or a payload. The cloud holds only the public
 * half, which is why a compromised cloud database cannot forge a device.
 */
export type DeviceIdentity = {
  deviceId: string;
  organizationId: string;
  deviceName: string;
  cloudUrl: string;
  platform: DevicePlatform;
  publicKey: string;
  privateKey: string;
  deviceToken: string;
  cloudPublicKey: string;
};

/**
 * The mapping that makes the whole trust boundary work: a cloud identifier on one side, an absolute local
 * directory on the other. It exists in exactly one place, this file, on this machine.
 */
export type WorkspaceMapping = {
  workspaceId: string;
  displayName: string;
  root: string;
  remoteFingerprint: string | null;
  addedAt: string;
};

export type ConnectorSettings = {
  identity: DeviceIdentity | null;
  workspaces: WorkspaceMapping[];
};

export const CONNECTOR_CAPABILITIES: readonly DeviceCapability[] = [
  'agent.run.read-only',
  'agent.run.workspace-write',
  'agent.input',
  'agent.cancel',
  'local.confirmation',
];
