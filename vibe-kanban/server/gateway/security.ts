const SENSITIVE_KEY = /(?:authorization|api[-_]?key|access[-_]?token|refresh[-_]?token|client[-_]?secret|credential(?![-_]?ref)|password|private[-_]?key|cookie)/i;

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
  return Object.entries(value).some(([key, item]) => SENSITIVE_KEY.test(key) || containsSensitiveKey(item));
}

export function assertSafePublicValue(value: unknown) {
  if (containsSensitiveKey(value)) throw new Error("public gateway value contains a sensitive key");
}

export function maskedCredential(label: string, present: boolean, updatedAt: string) {
  return { label, present, updatedAt };
}
