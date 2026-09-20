import { logger } from "../../logging.ts";
import { listUpstreamModels, probeAccount, probeProvider } from "./health.ts";
import { createProviderRepository } from "./repository.ts";
import {
  RUNTIME_ENV_DEFAULTS,
  validateModelInput,
  validateProviderInput,
  validateRouteInput,
} from "./validation.ts";

export function createProviderRegistry(
  db: any,
  vault: any,
  options: { fetcher?: typeof fetch; accountProbe?: any } = {},
) {
  const repository = createProviderRepository(db);
  const credentialMap = () =>
    new Map(vault.list().map((item: any) => [item.id, item]));
  // Rows written before the runtime mapping existed fall back to the protocol default rather than to nothing.
  const runtimeEnvOf = (provider: any) => {
    const stored = provider.runtimeEnv;
    const defaults =
      RUNTIME_ENV_DEFAULTS[
        provider.protocol as keyof typeof RUNTIME_ENV_DEFAULTS
      ] || RUNTIME_ENV_DEFAULTS.custom;
    if (!stored || !stored.baseUrlVar || !stored.authVar)
      return {
        ...defaults,
        wireApi: stored?.wireApi || defaults.wireApi,
        auth: stored?.auth || defaults.auth || "credential",
        extra: stored?.extra || {},
      };
    return {
      baseUrlVar: stored.baseUrlVar,
      authVar: stored.authVar,
      wireApi: stored.wireApi || defaults.wireApi,
      auth: stored.auth || defaults.auth || "credential",
      extra: stored.extra || {},
    };
  };
  /**
   * The values behind a provider's extra variables, taken out of the vault at the moment of launching.
   *
   * A credential that has been deleted is left out rather than passed as an empty string: a runtime given a
   * blank organisation id fails in a way nobody can read, and a missing variable at least fails as itself.
   */
  const extraValues = (extra: Record<string, string>) => {
    const values: Record<string, string> = {};
    for (const [variable, credentialId] of Object.entries(extra || {})) {
      try {
        values[variable] = vault.resolve(credentialId);
      } catch {
        logger.warn("provider variable has no credential", {
          variable,
          credentialId,
        });
      }
    }
    return values;
  };

  /**
   * Moving plaintext provider variables into the vault, once.
   *
   * These were free text in a JSON column: an organisation id, a routing profile, and — because nothing stopped
   * it and the name check was only ever a guess — sometimes a key. There is no way to tell afterwards which was
   * which, so every one of them is sealed. The rewritten row holds a credential id, which is all it ever should
   * have held, and the plaintext is gone from the database.
   */
  const sealPlaintextVariables = () => {
    const known = credentialMap();
    for (const provider of repository.listProviders()) {
      const extra = provider.runtimeEnv?.extra;
      if (!extra || !Object.keys(extra).length) continue;
      const sealed: Record<string, string> = {};
      let changed = false;
      for (const [variable, value] of Object.entries(extra)) {
        const text = String(value ?? "");
        if (known.has(text)) {
          sealed[variable] = text;
          continue;
        }
        if (!text) continue;
        sealed[variable] = vault.upsert({
          label: `${provider.name} · ${variable}`,
          secret: text,
        }).id;
        changed = true;
      }
      if (!changed) continue;
      repository.saveProvider({
        ...provider,
        runtimeEnv: { ...provider.runtimeEnv, extra: sealed },
      });
      logger.info("provider variables moved into the vault", {
        provider: provider.id,
        variables: Object.keys(sealed),
      });
    }
  };
  try {
    sealPlaintextVariables();
  } catch (error) {
    // A workspace whose vault is locked still has to start; the values stay where they are until it is not.
    logger.warn("could not seal provider variables yet", {
      error: error instanceof Error ? error.message : String(error),
    });
  }

  const publicProvider = (provider: any) => {
    const credential = provider.credentialId
      ? credentialMap().get(provider.credentialId)
      : null;
    const { credentialId, ...safe } = provider;
    return {
      ...safe,
      runtimeEnv: runtimeEnvOf(provider),
      credentialRef:
        credential ||
        (credentialId
          ? {
              id: credentialId,
              label: "Unavailable credential",
              present: false,
              version: 0,
              hint: "",
              createdAt: "",
              updatedAt: "",
            }
          : undefined),
    };
  };
  const requireProvider = (id: string) => {
    const value = repository.provider(id);
    if (!value) throw new Error("provider not found");
    return value;
  };
  const requireModel = (id: string) => {
    const value = repository.model(id);
    if (!value) throw new Error("model not found");
    return value;
  };
  return {
    list() {
      return {
        providers: repository.listProviders().map(publicProvider),
        models: repository.listModels(),
        routes: repository.listRoutes(),
      };
    },
    provider(id: string) {
      return publicProvider(requireProvider(id));
    },
    saveProvider(input: Record<string, unknown>, id?: string) {
      const current = id ? requireProvider(id) : null;
      const validated = validateProviderInput({
        ...(current || {}),
        ...input,
        id: id || input.id,
      });
      const known = credentialMap();
      if (validated.credentialId && !known.has(String(validated.credentialId)))
        throw new Error("credential reference not found");
      // Every extra variable names a credential and nothing else. Checked here rather than in validation
      // because only this layer knows what the vault holds — and a variable pointing at nothing would launch a
      // runtime missing the one thing it was configured for.
      for (const [variable, credentialId] of Object.entries(
        (validated as any).runtimeEnv?.extra || {},
      ))
        if (!known.has(String(credentialId)))
          throw new Error(
            `${variable} must name a credential in the vault; values are not stored here`,
          );
      return publicProvider(repository.saveProvider(validated));
    },
    deleteProvider(id: string) {
      if (!repository.deleteProvider(id)) throw new Error("provider not found");
      return { deleted: true, id };
    },
    saveModel(input: Record<string, unknown>, id?: string) {
      const current = id ? requireModel(id) : null;
      const validated = validateModelInput({
        ...(current || {}),
        ...input,
        id: id || input.id,
      });
      requireProvider(String(validated.providerId));
      if (!id && repository.route(String(validated.id)))
        throw new Error("model id conflicts with an existing route alias");
      return repository.saveModel(validated);
    },
    deleteModel(id: string) {
      if (!repository.deleteModel(id)) throw new Error("model not found");
      return { deleted: true, id };
    },
    saveRoute(input: Record<string, unknown>, id?: string) {
      const current = id ? repository.route(id) : null;
      if (id && !current) throw new Error("route alias not found");
      const validated = validateRouteInput({
        ...(current || {}),
        ...input,
        id: id || input.id,
      });
      requireModel(String(validated.modelId));
      if (!id && repository.model(String(validated.id)))
        throw new Error("route alias conflicts with an existing model id");
      return repository.saveRoute(validated);
    },
    deleteRoute(id: string) {
      if (!repository.deleteRoute(id)) throw new Error("route alias not found");
      return { deleted: true, id };
    },
    resolve(name: string) {
      const direct = repository.model(name);
      const route = direct ? null : repository.route(name);
      if (route && !route.enabled) throw new Error("route alias is disabled");
      const model = direct || (route ? requireModel(route.modelId) : null);
      if (!model) throw new Error("model or route alias not found");
      const provider = requireProvider(model.providerId);
      if (!model.enabled || !provider.enabled)
        throw new Error("selected model or provider is disabled");
      return {
        requested: name,
        route: route || undefined,
        model,
        provider: publicProvider(provider),
      };
    },
    async withRuntimeConfig(
      name: string,
      runtimeId: string,
      action: (config: {
        model: string;
        runtimeId: string;
        environment: Record<string, string>;
        allowEnv: string[];
        secretEnv: string[];
        provider: {
          id: string;
          name: string;
          protocol: string;
          baseUrl: string;
          authVar: string;
          wireApi: string;
        };
      }) => Promise<any> | any,
    ) {
      const direct = repository.model(name);
      const route = direct ? null : repository.route(name);
      const model = direct || (route ? requireModel(route.modelId) : null);
      if (!model) throw new Error("model or route alias not found");
      const provider = requireProvider(model.providerId);
      if (!model.enabled || !provider.enabled || (route && !route.enabled))
        throw new Error("selected model or provider is disabled");
      // The runtime is launched with what this provider declares, the way an editor extension launches the CLI.
      const runtimeEnv = runtimeEnvOf(provider);
      const allowEnv = [
        runtimeEnv.baseUrlVar,
        runtimeEnv.authVar,
        ...Object.keys(runtimeEnv.extra),
      ];
      const account = runtimeEnv.auth === "account";
      // Every extra variable's value is a credential, resolved here and never held anywhere else. They all go in
      // secretEnv because the vault is where they came from: whatever a deployment put there, it put there to
      // keep, and the logs have no business deciding otherwise.
      const extras = extraValues(runtimeEnv.extra);
      const invoke = (secret?: string) =>
        action({
          model: model.upstreamId,
          runtimeId,
          allowEnv,
          secretEnv: [runtimeEnv.authVar, ...Object.keys(extras)],
          environment: account
            ? { ...extras }
            : {
                ...extras,
                [runtimeEnv.baseUrlVar]: provider.baseUrl,
                ...(secret ? { [runtimeEnv.authVar]: secret } : {}),
              },
          // A runtime that picks its endpoint from a config file is told which provider to use, so a file on the host cannot silently win.
          provider: {
            id: provider.id,
            name: provider.name,
            protocol: provider.protocol,
            baseUrl: provider.baseUrl,
            authVar: account || !secret ? "" : runtimeEnv.authVar,
            wireApi: runtimeEnv.wireApi,
          },
        });
      return provider.credentialId
        ? vault.withCredential(provider.credentialId, invoke)
        : invoke();
    },
    async withProxyConfig(
      name: string,
      action: (config: any) => Promise<any> | any,
    ) {
      const direct = repository.model(name);
      const route = direct ? null : repository.route(name);
      const model = direct || (route ? requireModel(route.modelId) : null);
      if (!model) throw new Error("model or route alias not found");
      const provider = requireProvider(model.providerId);
      if (!model.enabled || !provider.enabled || (route && !route.enabled))
        throw new Error("selected model or provider is disabled");
      const invoke = (secret?: string) =>
        action({
          protocol: provider.protocol,
          baseUrl: provider.baseUrl,
          secret,
          upstreamId: model.upstreamId,
          timeoutMs: provider.timeoutMs,
          model,
          provider: publicProvider(provider),
        });
      return provider.credentialId
        ? vault.withCredential(provider.credentialId, invoke)
        : invoke();
    },
    /** The models the provider itself reports, so a model is chosen from a list rather than typed from memory. */
    async upstreamModels(id: string) {
      const provider = requireProvider(id);
      const run = (secret: string | null) =>
        listUpstreamModels(provider, secret, options.fetcher);
      const known = new Set(
        repository
          .listModels()
          .filter((model: any) => model.providerId === id)
          .map((model: any) => model.upstreamId),
      );
      const models = provider.credentialId
        ? await vault.withCredential(provider.credentialId, run)
        : await run(null);
      return models.map((model: any) => ({
        ...model,
        imported: known.has(model.id),
      }));
    },
    async health(id: string) {
      const provider = requireProvider(id);
      // A provider that borrows this machine's sign-in is checked by asking the runtime, not by calling an endpoint.
      if (runtimeEnvOf(provider).auth === "account") {
        return publicProvider(repository.saveHealth(id, probeAccount(provider, options.accountProbe)));
      }
      const run = (secret: string | null) =>
        probeProvider(provider, secret, options.fetcher);
      let result;
      try {
        result = provider.credentialId
          ? await vault.withCredential(provider.credentialId, run)
          : await run(null);
      } catch {
        result = {
          status: "unavailable",
          checkedAt: new Date().toISOString(),
          latencyMs: 0,
          error: "configured credential is unavailable",
        };
      }
      return publicProvider(repository.saveHealth(id, result));
    },
  };
}
