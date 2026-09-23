/**
 * Redaction applied before anything is persisted, logged, broadcast, or acknowledged.
 *
 * The local application redacts on the way into SQLite and out over Socket.IO. The cloud has strictly more places
 * a secret can settle — an events table, a browser room, a worker log, an exported audit trail — so redaction
 * runs at the boundary of the protocol itself, on both sides, rather than at each of those places.
 */
const SENSITIVE_KEY = /(secret|token|password|passphrase|credential|api[-_]?key|authorization|cookie|private[-_]?key)/i;

/** Values that look like a credential regardless of the key they arrived under. */
const SENSITIVE_VALUE_PATTERNS: readonly RegExp[] = [
  /\bsk-[A-Za-z0-9_-]{16,}\b/g,
  /\bghp_[A-Za-z0-9]{20,}\b/g,
  /\bgithub_pat_[A-Za-z0-9_]{20,}\b/g,
  /\bxox[abprs]-[A-Za-z0-9-]{10,}\b/g,
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g,
  /-----BEGIN (?:RSA |EC |OPENSSH |PGP )?PRIVATE KEY-----[\s\S]*?-----END (?:RSA |EC |OPENSSH |PGP )?PRIVATE KEY-----/g,
  /\bAKIA[0-9A-Z]{16}\b/g,
];

export const REDACTED = '[redacted]';

const MAX_DEPTH = 12;

export const redactText = (value: string): string =>
  SENSITIVE_VALUE_PATTERNS.reduce(
    (text, pattern) => text.replace(pattern, REDACTED),
    value,
  );

const redactValue = (value: unknown, depth: number): unknown => {
  if (depth > MAX_DEPTH) {
    return REDACTED;
  }

  if (typeof value === 'string') {
    return redactText(value);
  }

  if (Array.isArray(value)) {
    return value.map((entry) => redactValue(entry, depth + 1));
  }

  if (value && typeof value === 'object') {
    const source = value as Record<string, unknown>;
    const result: Record<string, unknown> = {};

    for (const [key, entry] of Object.entries(source)) {
      result[key] = SENSITIVE_KEY.test(key) ? REDACTED : redactValue(entry, depth + 1);
    }

    return result;
  }

  return value;
};

export const redact = <T>(value: T): T => redactValue(value, 0) as T;

/** `true` when the value still carries something that looks like a credential. Used by the leak tests. */
export const containsSecret = (value: unknown): boolean => {
  const serialized = typeof value === 'string' ? value : JSON.stringify(value ?? null);

  return SENSITIVE_VALUE_PATTERNS.some((pattern) => {
    pattern.lastIndex = 0;

    return pattern.test(serialized);
  });
};
