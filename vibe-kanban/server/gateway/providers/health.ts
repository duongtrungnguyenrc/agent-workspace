import { spawnSync } from "node:child_process";
import { redactSensitiveValue } from "../security.ts";

function probeUrl(provider: any) {
  return `${provider.baseUrl.replace(/\/$/, "")}/models`;
}

function authHeaders(provider: any, secret: string | null) {
  const headers: Record<string, string> = { accept: "application/json" };
  if (secret && provider.protocol === "anthropic-compatible") {
    headers["x-api-key"] = secret;
    headers["anthropic-version"] = "2023-06-01";
  } else if (secret) headers.authorization = `Bearer ${secret}`;
  return headers;
}

/**
 * What the endpoint says it can serve. Typing model ids by hand is how a working provider ends up pointed at a model
 * it does not have, so the catalogue comes from the provider itself and the person only chooses from it.
 */
export async function listUpstreamModels(
  provider: any,
  secret: string | null,
  fetcher: typeof fetch = fetch,
) {
  const response = await fetcher(probeUrl(provider), {
    method: "GET",
    headers: authHeaders(provider, secret),
    redirect: "error",
    signal: AbortSignal.timeout(provider.timeoutMs),
  });
  if (!response.ok)
    throw new Error(
      `the provider returned HTTP ${response.status} when asked for its models`,
    );
  const body = await response.json().catch(() => null);
  const raw = Array.isArray(body)
    ? body
    : Array.isArray(body?.data)
      ? body.data
      : Array.isArray(body?.models)
        ? body.models
        : [];
  const seen = new Set<string>();
  const models = [];
  for (const entry of raw) {
    const id = String(
      typeof entry === "string" ? entry : entry?.id || entry?.name || "",
    ).trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    models.push({
      id,
      displayName: String(
        entry?.display_name || entry?.displayName || entry?.name || id,
      ).slice(0, 120),
      contextWindow:
        Number(
          entry?.context_window ||
            entry?.context_length ||
            entry?.max_context_window_tokens ||
            0,
        ) || null,
      ownedBy: String(entry?.owned_by || entry?.ownedBy || "").slice(0, 80),
    });
    if (models.length >= 500) break;
  }
  return models.sort((a, b) => a.id.localeCompare(b.id));
}

/**
 * A provider that uses the sign-in this machine already has cannot be probed with a key, because there is none. What
 * decides whether it works is whether the agent runtime is signed in, so that is what is asked.
 */
export function probeAccount(provider: any, runner = spawnSync) {
  const started = Date.now();
  const result = runner("claude", ["auth", "status"], {
    encoding: "utf8",
    timeout: 8_000,
  });
  const latencyMs = Date.now() - started;
  const checkedAt = new Date().toISOString();
  if (result.error || result.status !== 0) {
    return {
      status: "unavailable",
      checkedAt,
      latencyMs,
      error: "Claude Code is not installed or could not report its sign-in",
    };
  }
  let parsed: any = null;
  try {
    parsed = JSON.parse(String(result.stdout || ""));
  } catch {
    parsed = null;
  }
  if (!parsed)
    return {
      status: "degraded",
      checkedAt,
      latencyMs,
      error: "Claude Code did not report a sign-in status",
    };
  if (!parsed.loggedIn)
    return {
      status: "unavailable",
      checkedAt,
      latencyMs,
      error: "nobody is signed in: run `claude auth login` in a terminal",
    };
  return {
    status: "healthy",
    checkedAt,
    latencyMs,
    error: "",
    account: String(parsed.email || parsed.authMethod || "signed in"),
  };
}

export async function probeProvider(
  provider: any,
  secret: string | null,
  fetcher: typeof fetch = fetch,
) {
  const started = Date.now();
  const headers = authHeaders(provider, secret);
  try {
    const response = await fetcher(probeUrl(provider), {
      method: "GET",
      headers,
      redirect: "error",
      signal: AbortSignal.timeout(provider.timeoutMs),
    });
    const latencyMs = Date.now() - started;
    if (!response.ok) {
      return {
        status:
          response.status === 401 || response.status === 403
            ? "unavailable"
            : "degraded",
        checkedAt: new Date().toISOString(),
        latencyMs,
        error: `health probe returned HTTP ${response.status}`,
      };
    }
    return {
      status: "healthy",
      checkedAt: new Date().toISOString(),
      latencyMs,
      error: "",
    };
  } catch (error) {
    const safe = redactSensitiveValue(
      error instanceof Error ? error.message : String(error),
    );
    return {
      status: "unavailable",
      checkedAt: new Date().toISOString(),
      latencyMs: Date.now() - started,
      error: String(safe).slice(0, 500),
    };
  }
}
