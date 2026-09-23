/**
 * The protocol's error taxonomy.
 *
 * The first block mirrors `server/gateway/contracts.ts` in the local application so a run that moves from local
 * execution to cloud-coordinated execution keeps reporting the same failure to the same UI. The second block is
 * new vocabulary that only a distributed control plane can produce.
 */
export const PROTOCOL_ERROR_CODES = [
  // Shared with local-only mode.
  'authentication_required',
  'credential_unavailable',
  'provider_unavailable',
  'model_unavailable',
  'capability_mismatch',
  'budget_exceeded',
  'concurrency_limited',
  'workspace_invalid',
  'permission_denied',
  'runtime_unavailable',
  'runtime_interrupted',
  'cancelled',
  'invalid_request',
  'internal_error',
  // Introduced by the cloud/device split.
  'protocol_unsupported',
  'device_unknown',
  'device_revoked',
  'device_offline',
  'workspace_unavailable',
  'command_expired',
  'command_replayed',
  'signature_invalid',
  'approval_required',
  'approval_stale',
  'lease_lost',
  'tenant_mismatch',
] as const;

export type ProtocolErrorCode = (typeof PROTOCOL_ERROR_CODES)[number];

export type ProtocolError = {
  code: ProtocolErrorCode;
  message: string;
  retryable: boolean;
  details?: Record<string, string>;
};

/**
 * Codes that describe a condition the caller can wait out. Everything else is a decision: the command was wrong,
 * the trust check failed, or a human has to act. Retrying those only produces the same answer.
 */
const RETRYABLE: ReadonlySet<ProtocolErrorCode> = new Set([
  'provider_unavailable',
  'concurrency_limited',
  'runtime_unavailable',
  'device_offline',
  'workspace_unavailable',
  'lease_lost',
  'internal_error',
]);

export const isRetryable = (code: ProtocolErrorCode): boolean => RETRYABLE.has(code);

export const protocolError = (
  code: ProtocolErrorCode,
  message: string,
  details?: Record<string, string>,
): ProtocolError => ({
  code,
  message,
  retryable: isRetryable(code),
  ...(details ? { details } : {}),
});

export class ProtocolViolation extends Error {
  public readonly code: ProtocolErrorCode;
  public readonly details: Record<string, string> | undefined;

  constructor(code: ProtocolErrorCode, message: string, details?: Record<string, string>) {
    super(message);
    this.name = 'ProtocolViolation';
    this.code = code;
    this.details = details;
  }

  toProtocolError(): ProtocolError {
    return protocolError(this.code, this.message, this.details);
  }
}
