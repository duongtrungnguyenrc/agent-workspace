const SENSITIVE_KEY =
  /(?:authorization|api[-_]?key|access[-_]?token|refresh[-_]?token|client[-_]?secret|credential(?![-_]?(?:ref|id))|password|private[-_]?key|cookie)/i;
const SENSITIVE_VALUE =
  /(?:\b(?:sk|rk|pk)-[A-Za-z0-9_-]{8,}\b|\bsddh_[A-Za-z0-9_-]{43}\b|\bBearer\s+[A-Za-z0-9._~+/=-]+)/gi;
const configuredSecrets = new Set<string>();

export function registerSensitiveValue(value: string) {
  if (value) configuredSecrets.add(value);
}

export function containsSensitiveKey(value: unknown): boolean {
  if (!value || typeof value !== "object") return false;
  if (Array.isArray(value)) return value.some(containsSensitiveKey);
  return Object.entries(value).some(([key, item]) => SENSITIVE_KEY.test(key) || containsSensitiveKey(item));
}

export function redactSensitiveValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(redactSensitiveValue);
  if (typeof value === "string") {
    let safe = value.replace(SENSITIVE_VALUE, "[REDACTED]");
    for (const secret of configuredSecrets) safe = safe.split(secret).join("[REDACTED]");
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
