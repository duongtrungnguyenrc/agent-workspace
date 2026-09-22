import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

/**
 * What Codex's own configuration decides for itself.
 *
 * A run that selected no model or route is, by design, left to the agent's own configuration. For Codex that means
 * `~/.codex/config.toml`, which may point every turn at a third-party provider and name the environment variable
 * holding its key. Vibe Kanban launches runtimes with a stripped environment, so that variable is dropped and Codex
 * fails with `Missing environment variable: <NAME>` — which reads like the credential vault was ignored, when in fact
 * no provider was ever resolved for the run. Reading the file is what lets the launch say so, or carry the variable.
 */

export type CodexProviderConfig = {
  configPath: string;
  /** The provider Codex would use, as named by the active profile or the top-level setting. */
  provider: string;
  /** The environment variable that provider reads its key from, empty when it declares none. */
  envKey: string;
};

// Only the shape this needs: `key = "value"` on its own line, and the table header above it.
const TABLE = /^\s*\[([^\]]+)]\s*$/;
const ENTRY = /^\s*([A-Za-z0-9_-]+)\s*=\s*"([^"]*)"/;

function unquote(segment: string) {
  return segment.replace(/^"(.*)"$/, "$1");
}

/** `model_providers.my_provider` and `model_providers."my provider"` name the same table. */
function tablePath(header: string) {
  return header.split(".").map(unquote);
}

export function codexHome(env: NodeJS.ProcessEnv = process.env) {
  return env.CODEX_HOME || join(env.HOME || homedir(), ".codex");
}

/**
 * The provider Codex would pick on its own, and the variable it expects to find the key in. Deliberately a small
 * reader rather than a TOML parser: it needs three keys out of a file it does not own, and a file it cannot parse
 * should leave the launch exactly as it was rather than fail it.
 */
export function readCodexProviderConfig(
  env: NodeJS.ProcessEnv = process.env,
  readFile: (path: string) => string = (path) => readFileSync(path, "utf8"),
): CodexProviderConfig | null {
  const configPath = join(codexHome(env), "config.toml");
  let text: string;
  try {
    if (!existsSync(configPath)) return null;
    text = readFile(configPath);
  } catch {
    return null;
  }
  let table: string[] = [];
  let rootProvider = "";
  let activeProfile = "";
  const profileProviders = new Map<string, string>();
  const providerKeys = new Map<string, string>();
  for (const line of text.split("\n")) {
    const header = TABLE.exec(line);
    if (header) {
      table = tablePath(header[1]);
      continue;
    }
    const entry = ENTRY.exec(line);
    if (!entry) continue;
    const [, key, value] = entry;
    if (!table.length) {
      if (key === "model_provider") rootProvider = value;
      if (key === "profile") activeProfile = value;
      continue;
    }
    if (
      table.length === 2 &&
      table[0] === "profiles" &&
      key === "model_provider"
    )
      profileProviders.set(table[1], value);
    if (
      table.length === 2 &&
      table[0] === "model_providers" &&
      key === "env_key"
    )
      providerKeys.set(table[1], value);
  }
  // A profile in use overrides the top-level choice, the same way Codex resolves it.
  const provider =
    (activeProfile && profileProviders.get(activeProfile)) || rootProvider;
  if (!provider) return null;
  return {
    configPath,
    provider,
    envKey: providerKeys.get(provider) || "",
  };
}

export type InheritedCodexCredential =
  | { status: "none" }
  | { status: "inherited"; config: CodexProviderConfig; value: string }
  | { status: "unset"; config: CodexProviderConfig };

/**
 * The credential a Codex run is entitled to when nothing else routed it.
 *
 * Only the one variable Codex's own configuration names, and only when the run is already deferring to that
 * configuration: the same key the person's terminal would have used to run `codex` by hand. Anything else in the host
 * environment stays out, which is the rule the stripped environment exists to enforce.
 */
export function inheritedCodexCredential(
  env: NodeJS.ProcessEnv = process.env,
  readConfig = readCodexProviderConfig,
): InheritedCodexCredential {
  const config = readConfig(env);
  if (!config || !config.envKey) return { status: "none" };
  const value = env[config.envKey];
  return value
    ? { status: "inherited", config, value: String(value) }
    : { status: "unset", config };
}

/** Said once, in the conversation, so a run that cannot possibly authenticate explains itself before it fails. */
export function unsetCredentialNotice(config: CodexProviderConfig) {
  return [
    `No model or route was selected, so this run fell back to Codex's own configuration (${config.configPath}).`,
    `That configuration selects the provider "${config.provider}", which reads its key from ${config.envKey}, and ${config.envKey} is not set for the Vibe Kanban server.`,
    "Select a model or route in Session settings to use a provider and credential configured here, or start Vibe Kanban with that variable exported.",
  ].join(" ");
}

/**
 * A Codex home Vibe Kanban owns.
 *
 * Codex reads `$CODEX_HOME/config.toml` for the provider, the model, the profile, and the MCP servers it should
 * start. On a developer's machine that file describes how *they* use Codex, and a run launched from here would
 * silently inherit all of it — a provider nobody selected, and MCP servers nobody asked a sandboxed run to spawn.
 * Pointing the run at a home of our own makes it reproducible: what the run does is what Vibe Kanban decided, passed
 * on the command line, and a person's own Codex setup is left alone.
 *
 * The sign-in is the exception. `auth.json` is a credential Codex itself issues and refreshes, and nothing here can
 * reproduce it, so it is linked rather than copied: a run with no configured provider still authenticates as the
 * person already did with `codex login`, and a refreshed token lands back where Codex expects it.
 */
export function ensureManagedCodexHome(
  root: string,
  env: NodeJS.ProcessEnv = process.env,
) {
  mkdirSync(root, { recursive: true });
  const config = join(root, "config.toml");
  // Written once. Codex keeps its own state here too — which directories it trusts, for one — and rewriting the file
  // on every launch would throw that away. What a run does is decided on the command line, not by this file.
  if (!existsSync(config))
    writeFileSync(
      config,
      [
        "# Written by Vibe Kanban. Runs are configured from the workspace, the provider registry,",
        "# and the credential vault, and are passed to Codex on the command line.",
        "# Nothing is read from the host's Codex home, so a run is the same on every machine.",
        "# To use your own Codex home instead, start Vibe Kanban with CODEX_HOME set.",
        "",
      ].join("\n"),
    );
  const link = join(root, "auth.json");
  const host = join(codexHome(env), "auth.json");
  // Only ever a link, and only when there is nothing there already: a file someone put here is theirs, not ours.
  try {
    if (
      host !== link &&
      existsSync(host) &&
      !lstatSync(link, { throwIfNoEntry: false })
    )
      symlinkSync(host, link);
  } catch {
    /* a machine that will not link still runs with whatever credential the provider supplies */
  }
  return root;
}
