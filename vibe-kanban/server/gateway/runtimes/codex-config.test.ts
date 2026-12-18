import assert from "node:assert/strict";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  codexHome,
  ensureManagedCodexHome,
  inheritedCodexCredential,
  readCodexProviderConfig,
  unsetCredentialNotice,
} from "./codex-config.ts";

function withConfig(body: string) {
  const home = mkdtempSync(join(tmpdir(), "sdd-codex-"));
  mkdirSync(home, { recursive: true });
  writeFileSync(join(home, "config.toml"), body);
  return { env: { CODEX_HOME: home } as NodeJS.ProcessEnv, home };
}

test("the provider Codex would pick on its own, and the variable it reads its key from", () => {
  const { env, home } = withConfig(`model = "cx/gpt-5.6"
model_provider = "my_provider"

[model_providers.my_provider]
name = "BnK AI Router"
base_url = "https://gateway.example.com/v1"
wire_api = "responses"
env_key = "BNK_ROUTER_AI_KEY"

[mcp_servers.playwright]
command = "npx"
`);
  try {
    assert.deepEqual(readCodexProviderConfig(env), {
      configPath: join(home, "config.toml"),
      provider: "my_provider",
      envKey: "BNK_ROUTER_AI_KEY",
    });
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("a profile in use decides, the way Codex resolves it", () => {
  const { env, home } = withConfig(`model_provider = "default_provider"
profile = "work"

[profiles.work]
model_provider = "router"

[model_providers.default_provider]
env_key = "IGNORED_KEY"

[model_providers.router]
env_key = "ROUTER_KEY"
`);
  try {
    assert.equal(readCodexProviderConfig(env)?.envKey, "ROUTER_KEY");
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("a quoted table name is the same table", () => {
  const { env, home } = withConfig(`model_provider = "my provider"

[model_providers."my provider"]
env_key = "QUOTED_KEY"
`);
  try {
    assert.equal(readCodexProviderConfig(env)?.envKey, "QUOTED_KEY");
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("a configuration that decides nothing leaves the launch alone", () => {
  const missing = mkdtempSync(join(tmpdir(), "sdd-codex-none-"));
  try {
    assert.equal(readCodexProviderConfig({ CODEX_HOME: missing }), null);
    assert.deepEqual(inheritedCodexCredential({ CODEX_HOME: missing }), {
      status: "none",
    });
  } finally {
    rmSync(missing, { recursive: true, force: true });
  }
  const { env, home } = withConfig(`model = "gpt-5"\n`);
  try {
    // No provider named at all: Codex uses its own default and needs nothing from here.
    assert.equal(readCodexProviderConfig(env), null);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("a provider that declares no variable is nothing to carry", () => {
  const { env, home } = withConfig(`model_provider = "openai"

[model_providers.openai]
name = "OpenAI"
`);
  try {
    assert.equal(inheritedCodexCredential(env).status, "none");
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("the named variable is carried when this machine has it, and named when it does not", () => {
  const { env, home } = withConfig(`model_provider = "router"

[model_providers.router]
env_key = "ROUTER_KEY"
`);
  try {
    const carried = inheritedCodexCredential({ ...env, ROUTER_KEY: "sk-1" });
    assert.equal(carried.status, "inherited");
    assert.equal(carried.status === "inherited" && carried.value, "sk-1");

    const unset = inheritedCodexCredential(env);
    assert.equal(unset.status, "unset");
    const notice = unsetCredentialNotice(unset.status === "unset" ? unset.config : ({} as any));
    // The message has to name the variable, the file, and the way out; the bare runtime error names only the first.
    assert.match(notice, /ROUTER_KEY/);
    assert.match(notice, /config\.toml/);
    assert.match(notice, /Session settings/);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("CODEX_HOME wins over the home directory, the way Codex reads it", () => {
  assert.equal(codexHome({ CODEX_HOME: "/somewhere/else" }), "/somewhere/else");
  assert.equal(codexHome({ HOME: "/Users/someone" }), join("/Users/someone", ".codex"));
});

test("a managed home describes itself and keeps nothing of the host's configuration", () => {
  const root = mkdtempSync(join(tmpdir(), "sdd-codex-managed-"));
  const host = mkdtempSync(join(tmpdir(), "sdd-codex-host-"));
  writeFileSync(
    join(host, "config.toml"),
    `model_provider = "my_provider"\n\n[model_providers.my_provider]\nenv_key = "HOST_KEY"\n\n[mcp_servers.playwright]\ncommand = "npx"\n`,
  );
  writeFileSync(join(host, "auth.json"), '{"token":"host"}');
  try {
    const managed = ensureManagedCodexHome(root, { CODEX_HOME: host });
    assert.equal(managed, root);
    const config = readFileSync(join(root, "config.toml"), "utf8");
    // Nothing the host chose survives: no provider, and no MCP server a sandboxed run never asked for.
    assert.equal(/model_provider/.test(config), false);
    assert.equal(/mcp_servers/.test(config), false);
    assert.match(config, /Written by SDD Space/);
    assert.match(config, /CODEX_HOME/);
    // Reading the managed home finds nothing to inherit, which is the point of pointing runs at it.
    assert.equal(readCodexProviderConfig({ CODEX_HOME: root }), null);
    assert.deepEqual(inheritedCodexCredential({ CODEX_HOME: root }), {
      status: "none",
    });
  } finally {
    rmSync(root, { recursive: true, force: true });
    rmSync(host, { recursive: true, force: true });
  }
});

test("the sign-in is linked, not copied, so a refreshed token lands where Codex expects it", (t) => {
  const root = mkdtempSync(join(tmpdir(), "sdd-codex-managed-"));
  const host = mkdtempSync(join(tmpdir(), "sdd-codex-host-"));
  writeFileSync(join(host, "auth.json"), '{"token":"host"}');
  try {
    try {
      symlinkSync(join(host, "auth.json"), join(root, "link-probe"), "file");
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (process.platform !== "win32" || (code !== "EPERM" && code !== "EACCES")) {
        throw error;
      }
      ensureManagedCodexHome(root, { CODEX_HOME: host });
      assert.equal(existsSync(join(root, "auth.json")), false);
      t.skip("Windows denied file symlink creation");
      return;
    }
    ensureManagedCodexHome(root, { CODEX_HOME: host });
    assert.equal(lstatSync(join(root, "auth.json")).isSymbolicLink(), true);
    assert.equal(readFileSync(join(root, "auth.json"), "utf8"), '{"token":"host"}');
    // Running again is safe, and never replaces what is already there.
    ensureManagedCodexHome(root, { CODEX_HOME: host });
    assert.equal(lstatSync(join(root, "auth.json")).isSymbolicLink(), true);
  } finally {
    rmSync(root, { recursive: true, force: true });
    rmSync(host, { recursive: true, force: true });
  }
});

test("a sign-in a person put in the managed home themselves is left alone", () => {
  const root = mkdtempSync(join(tmpdir(), "sdd-codex-managed-"));
  const host = mkdtempSync(join(tmpdir(), "sdd-codex-host-"));
  writeFileSync(join(host, "auth.json"), '{"token":"host"}');
  writeFileSync(join(root, "auth.json"), '{"token":"theirs"}');
  try {
    ensureManagedCodexHome(root, { CODEX_HOME: host });
    assert.equal(lstatSync(join(root, "auth.json")).isSymbolicLink(), false);
    assert.equal(readFileSync(join(root, "auth.json"), "utf8"), '{"token":"theirs"}');
  } finally {
    rmSync(root, { recursive: true, force: true });
    rmSync(host, { recursive: true, force: true });
  }
});

test("a managed home with no sign-in to link is still a usable home", () => {
  const root = mkdtempSync(join(tmpdir(), "sdd-codex-managed-"));
  const host = mkdtempSync(join(tmpdir(), "sdd-codex-host-"));
  try {
    ensureManagedCodexHome(root, { CODEX_HOME: host });
    assert.equal(existsSync(join(root, "config.toml")), true);
    assert.equal(existsSync(join(root, "auth.json")), false);
  } finally {
    rmSync(root, { recursive: true, force: true });
    rmSync(host, { recursive: true, force: true });
  }
});

test("Codex keeps its own state in the managed home, and a relaunch does not throw it away", () => {
  const root = mkdtempSync(join(tmpdir(), "sdd-codex-managed-"));
  try {
    ensureManagedCodexHome(root, {});
    // Codex writes here itself: which directories it trusts is recorded in this file, not by us.
    const config = join(root, "config.toml");
    writeFileSync(config, `${readFileSync(config, "utf8")}\n[projects."/work/repo"]\ntrust_level = "trusted"\n`);
    ensureManagedCodexHome(root, {});
    const after = readFileSync(config, "utf8");
    assert.match(after, /trust_level = "trusted"/);
    assert.match(after, /Written by SDD Space/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
