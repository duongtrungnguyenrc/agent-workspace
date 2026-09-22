import assert from "node:assert/strict";
import test from "node:test";
import {
  choiceStillOffered,
  hiddenModelNotice,
  modelChoicesFor,
  runtimeAcceptsProvider,
} from "./runtime-models.ts";

const provider = (id: string, protocol: string, baseUrlVar: string) =>
  ({
    id,
    name: `${id} provider`,
    protocol,
    runtimeEnv: {
      baseUrlVar,
      authVar: "X",
      wireApi: "responses",
      auth: "credential",
      extra: {},
    },
  }) as any;

const registry: any = {
  providers: [
    provider("openai", "openai-compatible", "OPENAI_BASE_URL"),
    provider("anthropic", "anthropic-compatible", "ANTHROPIC_BASE_URL"),
    provider("router", "custom", "OPENAI_BASE_URL"),
  ],
  models: [
    { id: "gpt", providerId: "openai", displayName: "GPT", enabled: true },
    {
      id: "sonnet",
      providerId: "anthropic",
      displayName: "Sonnet",
      enabled: true,
    },
    {
      id: "routed",
      providerId: "router",
      displayName: "Routed",
      enabled: true,
    },
    {
      id: "off",
      providerId: "openai",
      displayName: "Disabled",
      enabled: false,
    },
  ],
  routes: [
    { id: "fast", modelId: "gpt", name: "fast", enabled: true },
    { id: "deep", modelId: "sonnet", name: "deep", enabled: true },
  ],
};
const policies: any = [{ id: "auto", name: "Automatic", enabled: true }];

test("each agent accepts the providers it can actually read", () => {
  const anthropic = provider("a", "anthropic-compatible", "ANTHROPIC_BASE_URL");
  const openai = provider("o", "openai-compatible", "OPENAI_BASE_URL");
  // A custom provider pointed at an Anthropic endpoint is one Claude reads and Codex cannot be told about.
  const customAnthropic = provider("c", "custom", "ANTHROPIC_BASE_URL");

  assert.equal(runtimeAcceptsProvider("claude-code", anthropic), true);
  assert.equal(runtimeAcceptsProvider("claude-code", openai), false);
  assert.equal(runtimeAcceptsProvider("claude-code", customAnthropic), true);

  assert.equal(runtimeAcceptsProvider("codex", anthropic), false);
  assert.equal(runtimeAcceptsProvider("codex", openai), true);
  assert.equal(runtimeAcceptsProvider("codex", customAnthropic), false);

  // The sign-in this machine already has is Claude's, whatever the protocol column says.
  const account = provider("s", "anthropic-compatible", "ANTHROPIC_BASE_URL");
  account.runtimeEnv.auth = "account";
  assert.equal(runtimeAcceptsProvider("claude-code", account), true);
  assert.equal(runtimeAcceptsProvider("codex", account), false);

  // A runtime this does not know about is not one to hide things from.
  assert.equal(runtimeAcceptsProvider("something-new", anthropic), true);
});

test("the picker offers only what the selected agent will really use", () => {
  const codex = modelChoicesFor("codex", registry, policies);
  assert.deepEqual(
    codex.choices.map((choice) => `${choice.kind}:${choice.id}`),
    ["policy:auto", "route:fast", "model:gpt", "model:routed"],
  );
  // The Anthropic route and model are the two left out; a disabled model was never on offer.
  assert.equal(codex.hidden, 2);

  const claude = modelChoicesFor("claude-code", registry, policies);
  assert.deepEqual(
    claude.choices.map((choice) => `${choice.kind}:${choice.id}`),
    ["policy:auto", "route:deep", "model:sonnet"],
  );
  assert.equal(claude.hidden, 3);
});

test("a model says which provider it came from, so two of the same name are tellable apart", () => {
  const gpt = modelChoicesFor("codex", registry, policies).choices.find(
    (choice) => choice.id === "gpt",
  );
  assert.equal(gpt?.hint, "openai provider");
  const route = modelChoicesFor("codex", registry, policies).choices.find(
    (choice) => choice.id === "fast",
  );
  assert.equal(route?.hint, "Route to GPT");
});

test("a policy is offered whatever the agent, because it chooses at launch", () => {
  for (const runtime of ["codex", "claude-code"])
    assert.ok(
      modelChoicesFor(runtime, registry, policies).choices.some(
        (choice) => choice.kind === "policy",
      ),
    );
  assert.deepEqual(
    modelChoicesFor("codex", null, policies).choices.map((c) => c.id),
    ["auto"],
  );
});

test("switching agent does not leave an unusable target selected", () => {
  const codex = modelChoicesFor("codex", registry, policies).choices;
  const claude = modelChoicesFor("claude-code", registry, policies).choices;
  assert.equal(choiceStillOffered("gpt", codex), true);
  assert.equal(choiceStillOffered("gpt", claude), false);
  // Nothing selected is always fine: the run falls back to the agent's own configuration.
  assert.equal(choiceStillOffered("", claude), true);
});

test("the notice says what is missing, not just that something is", () => {
  assert.equal(hiddenModelNotice("codex", 0), "");
  assert.match(
    hiddenModelNotice("codex", 2),
    /2 configured targets are hidden/,
  );
  assert.match(hiddenModelNotice("codex", 2), /OpenAI-compatible/);
  assert.match(
    hiddenModelNotice("claude-code", 1),
    /1 configured target is hidden/,
  );
  assert.match(hiddenModelNotice("claude-code", 1), /Anthropic-compatible/);
});
