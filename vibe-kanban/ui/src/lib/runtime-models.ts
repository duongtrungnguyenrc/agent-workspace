import type {
  GatewayProvider,
  GatewayRegistry,
  GatewayRoutingPolicy,
} from "../types/gateway";

/**
 * Which configured models a given agent can actually be pointed at.
 *
 * A provider is reached through environment variables, and the two runtimes read different ones: the Claude SDK takes
 * `ANTHROPIC_BASE_URL` and the token beside it, while Codex is handed an OpenAI-shaped provider on its command line
 * and is never told about an Anthropic endpoint at all. Offering every model to every runtime means a run that
 * silently ignores the provider and falls back to whatever the machine's own configuration says — so the picker only
 * offers what the selected agent will really use, and says how many it left out.
 */

export type ModelChoice = {
  id: string;
  kind: "policy" | "route" | "model";
  label: string;
  /** The provider behind it, so two models with the same name are still tellable apart. */
  hint: string;
};

const ANTHROPIC = /^ANTHROPIC/i;

export function runtimeAcceptsProvider(
  runtimeId: string,
  provider: Pick<GatewayProvider, "protocol" | "runtimeEnv">,
) {
  const baseUrlVar = String(provider.runtimeEnv?.baseUrlVar || "");
  const anthropic =
    provider.protocol === "anthropic-compatible" ||
    ANTHROPIC.test(baseUrlVar) ||
    provider.runtimeEnv?.auth === "account";
  if (runtimeId === "claude-code") return anthropic;
  // Codex speaks the OpenAI wire protocols; an Anthropic endpoint is not something it can be configured with.
  if (runtimeId === "codex") return !anthropic;
  // A runtime this does not know about is not one to hide things from.
  return true;
}

/**
 * What the picker should offer for this agent. Routing policies are kept whatever the runtime: a policy chooses at
 * launch and can name a target for either one.
 */
export function modelChoicesFor(
  runtimeId: string,
  registry: GatewayRegistry | null,
  policies: GatewayRoutingPolicy[],
): { choices: ModelChoice[]; hidden: number } {
  const choices: ModelChoice[] = policies
    .filter((policy) => policy.enabled)
    .map((policy) => ({
      id: policy.id,
      kind: "policy" as const,
      label: policy.name,
      hint: "Chooses at launch",
    }));
  if (!registry) return { choices, hidden: 0 };

  const providers = new Map(
    registry.providers.map((provider) => [provider.id, provider]),
  );
  const usable = (modelId: string) => {
    const model = registry.models.find((item) => item.id === modelId);
    const provider = model ? providers.get(model.providerId) : undefined;
    return model && provider
      ? runtimeAcceptsProvider(runtimeId, provider)
      : false;
  };
  let hidden = 0;

  for (const route of registry.routes) {
    if (!route.enabled) continue;
    if (!usable(route.modelId)) {
      hidden += 1;
      continue;
    }
    const model = registry.models.find((item) => item.id === route.modelId);
    choices.push({
      id: route.id,
      kind: "route",
      label: route.name,
      hint: model ? `Route to ${model.displayName}` : "Route",
    });
  }

  for (const model of registry.models) {
    if (!model.enabled) continue;
    if (!usable(model.id)) {
      hidden += 1;
      continue;
    }
    choices.push({
      id: model.id,
      kind: "model",
      label: model.displayName,
      hint: providers.get(model.providerId)?.name || "",
    });
  }
  return { choices, hidden };
}

/** Whether a selection survives a change of agent: switching runtime must not leave an unusable target selected. */
export function choiceStillOffered(selected: string, choices: ModelChoice[]) {
  return !selected || choices.some((choice) => choice.id === selected);
}

/** Said once, under the picker, when a configured provider is not one this agent can reach. */
export function hiddenModelNotice(runtimeId: string, hidden: number) {
  if (!hidden) return "";
  const agent = runtimeId === "claude-code" ? "Claude" : "Codex";
  const wants =
    runtimeId === "claude-code"
      ? "an Anthropic-compatible provider"
      : "an OpenAI-compatible provider";
  return `${hidden} configured ${hidden === 1 ? "target is" : "targets are"} hidden: ${agent} needs ${wants}.`;
}
