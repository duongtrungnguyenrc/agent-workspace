/**
 * Protocol versioning and capability negotiation.
 *
 * The cloud and the Electron connector ship separately, so neither can assume the other's build. A session begins
 * by agreeing on two things: a protocol version both sides implement, and the intersection of what the device
 * offers with what the cloud is willing to ask for. Anything outside that intersection is never dispatched, which
 * is what keeps a newer cloud from sending a command an older connector would mishandle.
 */
import type { ProtocolError } from '../errors';
import { protocolError } from '../errors';

/** Bumped whenever an envelope's shape changes in a way an older peer cannot read. */
export const PROTOCOL_VERSION = 1;

/** The oldest version this build still accepts from a peer. Raising it forces connectors to upgrade. */
export const MINIMUM_SUPPORTED_PROTOCOL_VERSION = 1;

export const DEVICE_CAPABILITIES = [
  'agent.run.read-only',
  'agent.run.workspace-write',
  'agent.run.full-workspace',
  'agent.input',
  'agent.cancel',
  'agent.resume',
  'workspace.inspect',
  'artifact.upload',
  'local.confirmation',
] as const;

export type DeviceCapability = (typeof DEVICE_CAPABILITIES)[number];

export const isDeviceCapability = (value: unknown): value is DeviceCapability =>
  typeof value === 'string' && (DEVICE_CAPABILITIES as readonly string[]).includes(value);

export type NegotiationRequest = {
  protocolVersion: number;
  appVersion: string;
  capabilities: readonly string[];
};

export type NegotiatedSession = {
  protocolVersion: number;
  capabilities: readonly DeviceCapability[];
};

export type NegotiationResult =
  | { ok: true; session: NegotiatedSession }
  | { ok: false; error: ProtocolError };

export type NegotiationPolicy = {
  /** What this cloud build knows how to dispatch. */
  supportedCapabilities: readonly DeviceCapability[];
  /** Lowest connector build the operator still trusts, as a semver-ish dotted string. */
  minimumAppVersion?: string;
};

/**
 * Compares two dotted version strings numerically segment by segment. Missing segments read as zero, so `1.2`
 * and `1.2.0` compare equal. Non-numeric suffixes are ignored rather than rejected, because a connector built
 * from a tag like `1.4.0-beta.2` is still a 1.4.0 connector for the purpose of a minimum-version gate.
 */
export const compareVersions = (left: string, right: string): number => {
  const parse = (value: string): number[] =>
    value
      .split('.')
      .map((segment) => Number.parseInt(segment, 10))
      .map((segment) => (Number.isNaN(segment) ? 0 : segment));

  const a = parse(left);
  const b = parse(right);
  const length = Math.max(a.length, b.length);

  for (let index = 0; index < length; index += 1) {
    const difference = (a[index] ?? 0) - (b[index] ?? 0);
    if (difference !== 0) {
      return difference < 0 ? -1 : 1;
    }
  }

  return 0;
};

export function negotiateSession(
  request: NegotiationRequest,
  policy: NegotiationPolicy,
): NegotiationResult {
  if (
    !Number.isInteger(request.protocolVersion) ||
    request.protocolVersion < MINIMUM_SUPPORTED_PROTOCOL_VERSION ||
    request.protocolVersion > PROTOCOL_VERSION
  ) {
    return {
      ok: false,
      error: protocolError(
        'protocol_unsupported',
        `protocol version ${String(request.protocolVersion)} is outside the supported range`,
        {
          minimum: String(MINIMUM_SUPPORTED_PROTOCOL_VERSION),
          maximum: String(PROTOCOL_VERSION),
        },
      ),
    };
  }

  if (policy.minimumAppVersion && compareVersions(request.appVersion, policy.minimumAppVersion) < 0) {
    return {
      ok: false,
      error: protocolError('protocol_unsupported', 'connector version is below the minimum accepted build', {
        appVersion: request.appVersion,
        minimumAppVersion: policy.minimumAppVersion,
      }),
    };
  }

  const offered = request.capabilities.filter(isDeviceCapability);
  const capabilities = policy.supportedCapabilities.filter((capability) =>
    offered.includes(capability),
  );

  if (capabilities.length === 0) {
    return {
      ok: false,
      error: protocolError('capability_mismatch', 'device offered no capability this cloud can dispatch'),
    };
  }

  return {
    ok: true,
    session: { protocolVersion: request.protocolVersion, capabilities },
  };
}

/** The capability a run needs, derived from the filesystem authority it asked for. */
export const capabilityForMode = (
  mode: 'read-only' | 'workspace-write' | 'full-workspace',
): DeviceCapability => {
  switch (mode) {
    case 'read-only':
      return 'agent.run.read-only';
    case 'workspace-write':
      return 'agent.run.workspace-write';
    default:
      return 'agent.run.full-workspace';
  }
};
