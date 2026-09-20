import type {
  ProviderAuthMode,
  ModelCapabilities,
  ProviderProtocol,
  ProviderRuntimeEnv,
  ProviderWireApi,
} from "../contracts.ts";

const ID_PATTERN = /^[a-z0-9][a-z0-9._-]{0,79}$/;
const PROTOCOLS = new Set<ProviderProtocol>([
  "openai-compatible",
  "anthropic-compatible",
  "custom",
]);
const ENV_NAME = /^[A-Z][A-Z0-9_]{0,63}$/;
const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * What the agent runtimes read by default. Claude Code talks to a third-party gateway through
 * ANTHROPIC_AUTH_TOKEN rather than ANTHROPIC_API_KEY, which is the first-party variable.
 */
export const RUNTIME_ENV_DEFAULTS: Record<
  ProviderProtocol,
  ProviderRuntimeEnv
> = {
  "anthropic-compatible": {
    baseUrlVar: "ANTHROPIC_BASE_URL",
    authVar: "ANTHROPIC_AUTH_TOKEN",
    wireApi: "responses",
    auth: "credential",
    extra: {},
  },
  "openai-compatible": {
    baseUrlVar: "OPENAI_BASE_URL",
    authVar: "OPENAI_API_KEY",
    wireApi: "responses",
    auth: "credential",
    extra: {},
  },
  custom: {
    baseUrlVar: "OPENAI_BASE_URL",
    authVar: "OPENAI_API_KEY",
    wireApi: "responses",
    auth: "credential",
    extra: {},
  },
};

export const WIRE_APIS: ProviderWireApi[] = ["chat", "responses"];
export const AUTH_MODES: ProviderAuthMode[] = ["credential", "account"];

export function validateRuntimeEnv(
  value: unknown,
  protocol: ProviderProtocol,
): ProviderRuntimeEnv {
  const defaults =
    RUNTIME_ENV_DEFAULTS[protocol] || RUNTIME_ENV_DEFAULTS.custom;
  if (value === undefined || value === null) return { ...defaults, extra: {} };
  if (typeof value !== "object" || Array.isArray(value))
    throw new Error("runtime environment must be an object");
  const input = value as Record<string, unknown>;
  const name = (raw: unknown, fallback: string, label: string) => {
    const candidate = String(raw ?? fallback).trim() || fallback;
    if (!ENV_NAME.test(candidate))
      throw new Error(
        `${label} must be an uppercase environment variable name`,
      );
    return candidate;
  };
  const baseUrlVar = name(
    input.baseUrlVar,
    defaults.baseUrlVar,
    "runtime base URL variable",
  );
  const authVar = name(
    input.authVar,
    defaults.authVar,
    "runtime credential variable",
  );
  if (baseUrlVar === authVar)
    throw new Error("runtime base URL and credential variables must differ");
  const wireApi = String(
    input.wireApi ?? defaults.wireApi,
  ).trim() as ProviderWireApi;
  if (!WIRE_APIS.includes(wireApi))
    throw new Error(`runtime wire API must be one of ${WIRE_APIS.join(", ")}`);
  const extra: Record<string, string> = {};
  const rawExtra = input.extra;
  if (rawExtra !== undefined && rawExtra !== null) {
    if (typeof rawExtra !== "object" || Array.isArray(rawExtra))
      throw new Error("runtime environment extras must be an object");
    for (const [key, raw] of Object.entries(
      rawExtra as Record<string, unknown>,
    )) {
      const variable = name(key, key, `runtime variable ${key}`);
      if (variable === baseUrlVar || variable === authVar)
        throw new Error(`${variable} is already set by this provider`);
      // What is stored is which credential holds the value, never the value. Guessing from the variable's name
      // which ones are secret was the old rule, and it was a guess: ORG_ID is not a secret until somebody's
      // deployment makes it one.
      const credentialId = String(raw ?? "").trim();
      if (!credentialId)
        throw new Error(`${variable} needs a credential from the vault`);
      if (!ID_PATTERN.test(credentialId) && !UUID_PATTERN.test(credentialId))
        throw new Error(`${variable} must name a credential in the vault`);
      extra[variable] = credentialId;
    }
  }
  if (Object.keys(extra).length > 12)
    throw new Error(
      "a provider may set at most 12 extra environment variables",
    );
  const auth = String(input.auth ?? defaults.auth ?? "credential").trim() as ProviderAuthMode;
  if (!AUTH_MODES.includes(auth)) throw new Error(`runtime authentication must be one of ${AUTH_MODES.join(", ")}`);
  if (auth === "account" && protocol !== "anthropic-compatible") {
    throw new Error("only an anthropic-compatible provider can use the sign-in this machine already has");
  }
  return { baseUrlVar, authVar, wireApi, auth, extra };
}

export function validateId(value: unknown, label: string) {
  const id = String(value || "").trim();
  if (!ID_PATTERN.test(id))
    throw new Error(
      `${label} must use lowercase letters, numbers, dots, underscores, or hyphens`,
    );
  return id;
}

export function validateProviderInput(
  input: Record<string, unknown>,
  partial = false,
) {
  const result: Record<string, unknown> = {};
  if (!partial || input.id !== undefined)
    result.id = validateId(input.id, "provider id");
  if (!partial || input.name !== undefined) {
    const name = String(input.name || "").trim();
    if (!name || name.length > 120)
      throw new Error(
        "provider name is required and must not exceed 120 characters",
      );
    result.name = name;
  }
  if (!partial || input.protocol !== undefined) {
    const protocol = String(input.protocol || "") as ProviderProtocol;
    if (!PROTOCOLS.has(protocol))
      throw new Error("unsupported provider protocol");
    result.protocol = protocol;
  }
  if (!partial || input.baseUrl !== undefined) {
    const raw = String(input.baseUrl || "")
      .trim()
      .replace(/\/$/, "");
    let url: URL;
    try {
      url = new URL(raw);
    } catch {
      throw new Error("provider base URL must be a valid URL");
    }
    if (!new Set(["http:", "https:"]).has(url.protocol))
      throw new Error("provider base URL must use http or https");
    if (url.username || url.password || url.search || url.hash)
      throw new Error(
        "provider base URL cannot contain credentials, query parameters, or fragments",
      );
    result.baseUrl = url.toString().replace(/\/$/, "");
  }
  if (input.credentialId !== undefined)
    result.credentialId = input.credentialId
      ? validateId(input.credentialId, "credential id")
      : null;
  if (!partial || input.timeoutMs !== undefined) {
    const timeout = Number(input.timeoutMs ?? 30_000);
    if (!Number.isInteger(timeout) || timeout < 1_000 || timeout > 300_000)
      throw new Error(
        "provider timeout must be between 1000 and 300000 milliseconds",
      );
    result.timeoutMs = timeout;
  }
  if (!partial || input.runtimeEnv !== undefined) {
    const protocol = (result.protocol || input.protocol) as ProviderProtocol;
    result.runtimeEnv = validateRuntimeEnv(input.runtimeEnv, protocol);
  }
  if (!partial || input.enabled !== undefined)
    result.enabled = input.enabled !== false;
  return result;
}

export function validateCapabilities(value: unknown): ModelCapabilities {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error("model capabilities are required");
  const input = value as Record<string, unknown>;
  const contextWindow = Number(input.contextWindow);
  const maxOutputTokens =
    input.maxOutputTokens === undefined
      ? undefined
      : Number(input.maxOutputTokens);
  if (!Number.isInteger(contextWindow) || contextWindow < 1)
    throw new Error("contextWindow must be a positive integer");
  if (
    maxOutputTokens !== undefined &&
    (!Number.isInteger(maxOutputTokens) ||
      maxOutputTokens < 1 ||
      maxOutputTokens > contextWindow)
  ) {
    throw new Error(
      "maxOutputTokens must be a positive integer no larger than contextWindow",
    );
  }
  for (const field of ["streaming", "tools", "vision", "reasoning"] as const) {
    if (typeof input[field] !== "boolean")
      throw new Error(`${field} capability must be boolean`);
  }
  return {
    contextWindow,
    ...(maxOutputTokens ? { maxOutputTokens } : {}),
    streaming: input.streaming as boolean,
    tools: input.tools as boolean,
    vision: input.vision as boolean,
    reasoning: input.reasoning as boolean,
  };
}

export function validatePricing(value: unknown) {
  if (value === undefined || value === null) return null;
  if (typeof value !== "object" || Array.isArray(value))
    throw new Error("pricing must be an object");
  const input = value as Record<string, unknown>;
  if (input.currency !== "USD") throw new Error("pricing currency must be USD");
  const inputPerMillion = Number(input.inputPerMillion);
  const outputPerMillion = Number(input.outputPerMillion);
  const cachedInputPerMillion =
    input.cachedInputPerMillion === undefined
      ? undefined
      : Number(input.cachedInputPerMillion);
  for (const [label, amount] of [
    ["inputPerMillion", inputPerMillion],
    ["outputPerMillion", outputPerMillion],
    ["cachedInputPerMillion", cachedInputPerMillion],
  ] as const) {
    if (amount !== undefined && (!Number.isFinite(amount) || amount < 0))
      throw new Error(`${label} must be a non-negative number`);
  }
  return {
    currency: "USD" as const,
    inputPerMillion,
    outputPerMillion,
    ...(cachedInputPerMillion === undefined ? {} : { cachedInputPerMillion }),
  };
}

export function validateModelInput(
  input: Record<string, unknown>,
  partial = false,
) {
  const result: Record<string, unknown> = {};
  if (!partial || input.id !== undefined)
    result.id = validateId(input.id, "model id");
  if (!partial || input.providerId !== undefined)
    result.providerId = validateId(input.providerId, "provider id");
  if (!partial || input.upstreamId !== undefined) {
    const upstreamId = String(input.upstreamId || "").trim();
    if (!upstreamId || upstreamId.length > 200)
      throw new Error("upstream model id is required");
    result.upstreamId = upstreamId;
  }
  if (!partial || input.displayName !== undefined) {
    const displayName = String(input.displayName || "").trim();
    if (!displayName || displayName.length > 120)
      throw new Error("model display name is required");
    result.displayName = displayName;
  }
  if (!partial || input.capabilities !== undefined)
    result.capabilities = validateCapabilities(input.capabilities);
  if (input.pricing !== undefined)
    result.pricing = validatePricing(input.pricing);
  if (!partial || input.enabled !== undefined)
    result.enabled = input.enabled !== false;
  return result;
}

export function validateRouteInput(
  input: Record<string, unknown>,
  partial = false,
) {
  const result: Record<string, unknown> = {};
  if (!partial || input.id !== undefined)
    result.id = validateId(input.id, "route alias");
  if (!partial || input.name !== undefined) {
    const name = String(input.name || "").trim();
    if (!name || name.length > 120) throw new Error("route name is required");
    result.name = name;
  }
  if (!partial || input.modelId !== undefined)
    result.modelId = validateId(input.modelId, "model id");
  if (input.description !== undefined)
    result.description = String(input.description || "")
      .trim()
      .slice(0, 500);
  if (!partial || input.enabled !== undefined)
    result.enabled = input.enabled !== false;
  return result;
}
