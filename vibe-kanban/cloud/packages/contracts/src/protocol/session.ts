/**
 * The device session: handshake, resume, and acknowledgement.
 *
 * A device never listens on a port. It dials out, proves it holds the private key it enrolled with, tells the
 * cloud how far it got before the link dropped, and then receives commands. Everything needed to make reconnect
 * safe — which events the cloud already has, which commands the device already knows about — is exchanged here,
 * once, before a single live message flows.
 */
import type { DeviceId, Id, RunId, Timestamp } from '../identifiers';
import type { CommandEnvelope } from './command';
import type { DeviceEvent } from './event';
import type { DeviceCapability, NegotiatedSession } from './version';

export const DEVICE_PLATFORMS = ['darwin', 'win32', 'linux'] as const;
export type DevicePlatform = (typeof DEVICE_PLATFORMS)[number];

/**
 * What a device says about a workspace it can reach. Deliberately path-free: a fingerprint of the Git remote and
 * the active branch are enough for a person to recognize the workspace in the console, and reveal nothing about
 * the machine's directory layout.
 */
export type WorkspaceAdvertisement = {
  workspaceId: Id;
  displayName: string;
  remoteFingerprint: string | null;
  branch: string | null;
  available: boolean;
  capabilities: readonly DeviceCapability[];
};

/** Where the device got to before the link dropped, per run and per command. */
export type ResumeState = {
  /** Highest cloud-assigned sequence the device has seen acknowledged, keyed by run. */
  acknowledgedSequenceByRun: Record<RunId, number>;
  /** Commands the device has already received, so the cloud does not redeliver them as new work. */
  knownCommandIds: Id[];
  /** Runs the device still has a live child process for. */
  activeRunIds: RunId[];
};

export type DeviceHello = {
  protocolVersion: number;
  deviceId: DeviceId;
  appVersion: string;
  platform: DevicePlatform;
  capabilities: readonly DeviceCapability[];
  workspaces: WorkspaceAdvertisement[];
  resume: ResumeState;
  /** Base64 ed25519 signature over the challenge nonce, proving the device still holds its enrolled key. */
  challengeSignature: string;
};

export type CloudWelcome = {
  protocolVersion: number;
  session: NegotiatedSession;
  /** The key the device verifies every command signature against. */
  cloudPublicKey: string;
  serverTime: Timestamp;
  /** Runs the cloud believes are still live on this device, so the connector can reconcile against its own state. */
  expectedActiveRunIds: RunId[];
  /** Commands the cloud will redeliver immediately after the welcome. */
  pendingCommandIds: Id[];
  heartbeatIntervalMs: number;
};

/** Sent by the cloud before the hello, so the signature in the hello cannot be replayed from an earlier session. */
export type SessionChallenge = {
  nonce: string;
  issuedAt: Timestamp;
  expiresAt: Timestamp;
};

/** The device's answer to a delivered command, sent before it starts any work. */
export type CommandAcknowledgement = {
  commandId: Id;
  /** `received` means durably stored. `accepted` means validation passed and execution has begun. */
  status: 'received' | 'accepted' | 'rejected';
  at: Timestamp;
  /** Populated only for `rejected`, and always one of the protocol error codes. */
  reason?: string;
};

/** The cloud's answer to a batch of events, so the device can drop them from its outbox. */
export type EventAcknowledgement = {
  runId: RunId;
  /** Every event up to and including this cloud-assigned sequence is durably stored. */
  throughSequence: number;
  at: Timestamp;
};

/**
 * Socket channel names. Both sides import these rather than typing the strings, so a rename is a compile error
 * instead of a silently dead listener.
 */
export const DEVICE_CHANNELS = {
  challenge: 'session.challenge',
  hello: 'session.hello',
  welcome: 'session.welcome',
  command: 'command.dispatch',
  commandAck: 'command.ack',
  events: 'event.batch',
  eventAck: 'event.ack',
  heartbeat: 'session.heartbeat',
} as const;

export const CONSOLE_CHANNELS = {
  runEvent: 'run.event',
  runState: 'run.state',
  deviceState: 'device.state',
} as const;

export type DeviceCommandMessage = { command: CommandEnvelope };
export type DeviceEventBatch = { events: DeviceEvent[] };

/** Room names for realtime fan-out. Every subscription is scoped to one of these, never to a bare socket. */
export const roomForOrganization = (organizationId: Id): string => `org:${organizationId}`;
export const roomForProject = (projectId: Id): string => `project:${projectId}`;
export const roomForRun = (runId: RunId): string => `run:${runId}`;
export const roomForDevice = (deviceId: DeviceId): string => `device:${deviceId}`;
