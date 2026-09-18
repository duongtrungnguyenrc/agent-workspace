import { homedir } from "node:os";
import { join, resolve } from "node:path";

export type NetworkSecurityConfig = {
  lanEnabled: boolean;
  bindHost: string;
  authConfigured: boolean;
  sessionTtlHours: number;
  allowedOrigins: string[];
};

export const DEFAULT_MASTER_KEY_PATH = join(
  homedir(),
  ".config",
  "vibe-kanban",
  "master.key",
);

export function isLoopbackHost(host: string) {
  const normalized = host
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/g, "");
  return (
    normalized === "localhost" ||
    normalized === "::1" ||
    normalized === "0:0:0:0:0:0:0:1" ||
    /^127(?:\.\d{1,3}){3}$/.test(normalized)
  );
}

function booleanSetting(value: unknown) {
  return value === true || value === "true" || value === "1";
}

export function readNetworkConfig(
  db: any,
  setting: (db: any, key: string, fallback?: string | null) => string | null,
): NetworkSecurityConfig {
  const origins = String(setting(db, "gateway_allowed_origins", "") || "")
    .split(",")
    .map((origin) => origin.trim())
    .filter(Boolean);
  const ttl = Number(setting(db, "gateway_session_ttl_hours", "12"));
  return {
    lanEnabled: booleanSetting(setting(db, "gateway_lan_enabled", "false")),
    bindHost: String(setting(db, "gateway_bind_host", "0.0.0.0") || "0.0.0.0"),
    authConfigured: Boolean(setting(db, "gateway_password_hash", "")),
    sessionTtlHours: Number.isFinite(ttl) && ttl >= 1 && ttl <= 168 ? ttl : 12,
    allowedOrigins: origins,
  };
}

export function resolveServerHost(
  explicitHost: unknown,
  config: NetworkSecurityConfig,
) {
  const host = String(
    explicitHost || (config.lanEnabled ? config.bindHost : "127.0.0.1"),
  );
  if (!isLoopbackHost(host) && (!config.lanEnabled || !config.authConfigured)) {
    throw new Error(
      "non-loopback binding requires LAN mode and a configured password",
    );
  }
  return host;
}

export function masterKeyPath() {
  return resolve(
    process.env.VIBE_KANBAN_MASTER_KEY_FILE || DEFAULT_MASTER_KEY_PATH,
  );
}
