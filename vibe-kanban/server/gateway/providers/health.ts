import { redactSensitiveValue } from "../security.ts";

function probeUrl(provider: any) {
  return `${provider.baseUrl.replace(/\/$/, "")}/models`;
}

export async function probeProvider(provider: any, secret: string | null, fetcher: typeof fetch = fetch) {
  const started = Date.now();
  const headers: Record<string, string> = { accept: "application/json" };
  if (secret && provider.protocol === "anthropic-compatible") {
    headers["x-api-key"] = secret;
    headers["anthropic-version"] = "2023-06-01";
  } else if (secret) headers.authorization = `Bearer ${secret}`;
  try {
    const response = await fetcher(probeUrl(provider), { method: "GET", headers, redirect: "error", signal: AbortSignal.timeout(provider.timeoutMs) });
    const latencyMs = Date.now() - started;
    if (!response.ok) {
      return { status: response.status === 401 || response.status === 403 ? "unavailable" : "degraded", checkedAt: new Date().toISOString(), latencyMs, error: `health probe returned HTTP ${response.status}` };
    }
    return { status: "healthy", checkedAt: new Date().toISOString(), latencyMs, error: "" };
  } catch (error) {
    const safe = redactSensitiveValue(error instanceof Error ? error.message : String(error));
    return { status: "unavailable", checkedAt: new Date().toISOString(), latencyMs: Date.now() - started, error: String(safe).slice(0, 500) };
  }
}
