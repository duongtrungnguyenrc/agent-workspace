import { redactSensitiveValue } from "../../server/security/redaction.ts";

export const DEFAULT_MCP_MAX_BYTES = 64 * 1024;

/**
 * Redact and serialize an MCP response payload. If a result with a `matches` array
 * exceeds maxBytes, trim trailing items and mark `truncated: true` instead of crashing.
 */
export function fitMcpPayload(value: unknown, maxBytes = DEFAULT_MCP_MAX_BYTES): string {
  const redacted = redactSensitiveValue(value);
  let text = JSON.stringify(redacted);
  if (Buffer.byteLength(text, "utf8") <= maxBytes) return text;

  if (
    redacted &&
    typeof redacted === "object" &&
    !Array.isArray(redacted) &&
    Array.isArray((redacted as { matches?: unknown[] }).matches)
  ) {
    const clone = {
      ...(redacted as Record<string, unknown>),
      matches: [...(redacted as { matches: unknown[] }).matches],
      truncated: true,
    };
    while (clone.matches.length > 0) {
      text = JSON.stringify(clone);
      if (Buffer.byteLength(text, "utf8") <= maxBytes) return text;
      clone.matches.pop();
    }
    if ("graph" in clone) delete clone.graph;
    if ("blockingConflicts" in clone) delete clone.blockingConflicts;
    text = JSON.stringify(clone);
    if (Buffer.byteLength(text, "utf8") <= maxBytes) return text;
  }

  throw new Error("MCP result exceeds its byte limit");
}
