import type { Socket } from 'socket.io';
import type { DeviceCapability } from '@vibe-kanban-cloud/contracts';

/**
 * What the server remembers about one connected device, kept on the socket itself.
 *
 * `challengeNonce` lives here rather than in a shared map because it belongs to exactly one connection and must
 * die with it: a nonce that outlives its socket is a nonce that can be replayed.
 */
export type DeviceSocketState = {
  deviceId: string;
  organizationId: string;
  sessionId: string | null;
  challengeNonce: string;
  challengeExpiresAt: number;
  authenticated: boolean;
  capabilities: readonly DeviceCapability[];
};

export type DeviceSocket = Socket & { data: DeviceSocketState };

export type ConsoleSocketState = {
  userId: string;
  email: string;
  /** Organizations this socket has proved membership of. Rooms are only joined for these. */
  organizationIds: Set<string>;
};

export type ConsoleSocket = Socket & { data: ConsoleSocketState };
