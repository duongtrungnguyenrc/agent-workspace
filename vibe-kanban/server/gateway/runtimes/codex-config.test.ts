import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  codexHome,
  inheritedCodexCredential,
  readCodexProviderConfig,
  unsetCredentialNotice,
} from "./codex-config.ts";

function withConfig(body: string) {
  const home = mkdtempSync(join(tmpdir(), "vk-codex-"));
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
  const missing = mkdtempSync(join(tmpdir(), "vk-codex-none-"));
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
    const notice = unsetCredentialNotice(
      unset.status === "unset" ? unset.config : ({} as any),
    );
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
  assert.equal(codexHome({ HOME: "/Users/someone" }), "/Users/someone/.codex");
});
