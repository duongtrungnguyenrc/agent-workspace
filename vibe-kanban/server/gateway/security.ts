const SENSITIVE_KEY =
  /(?:authorization|api[-_]?key|access[-_]?token|refresh[-_]?token|client[-_]?secret|credential(?![-_]?(?:ref|id))|password|private[-_]?key|cookie)/i;
const SENSITIVE_VALUE =
  /(?:\b(?:sk|rk|pk)-[A-Za-z0-9_-]{8,}\b|\bsddh_[A-Za-z0-9_-]{43}\b|\bBearer\s+[A-Za-z0-9._~+/=-]+)/gi;
const configuredSecrets = new Set<string>();

export function registerSensitiveValue(value: string) {
  if (value) configuredSecrets.add(value);
}

export const GATEWAY_SECURITY_INVARIANTS = [
  "The server resolves credentials; browsers and ordinary read APIs receive masked metadata only.",
  "Credential ciphertext and its master key never share the same persistence path.",
  "Loopback is the default bind target; LAN mode requires explicit enablement and authentication.",
  "HTTP, Socket.IO, proxy, and agent-control endpoints enforce the same LAN authentication boundary.",
  "Every agent launch records its workspace root and permission mode before the child process starts.",
  "Logs, ticket events, run events, and public errors are redacted before persistence or broadcast.",
] as const;

export function containsSensitiveKey(value: unknown): boolean {
  if (!value || typeof value !== "object") return false;
  if (Array.isArray(value)) return value.some(containsSensitiveKey);
  return Object.entries(value).some(
    ([key, item]) => SENSITIVE_KEY.test(key) || containsSensitiveKey(item),
  );
}

export function assertSafePublicValue(value: unknown) {
  if (containsSensitiveKey(value))
    throw new Error("public gateway value contains a sensitive key");
}

export function redactSensitiveValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(redactSensitiveValue);
  if (typeof value === "string") {
    let safe = value.replace(SENSITIVE_VALUE, "[REDACTED]");
    for (const secret of configuredSecrets)
      safe = safe.split(secret).join("[REDACTED]");
    return safe;
  }
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => [
      key,
      SENSITIVE_KEY.test(key) ? "[REDACTED]" : redactSensitiveValue(item),
    ]),
  );
}

export function maskedCredential(
  label: string,
  present: boolean,
  updatedAt: string,
) {
  return { label, present, updatedAt };
}
