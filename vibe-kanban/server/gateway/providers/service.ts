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
      if (
        validated.credentialId &&
        !credentialMap().has(String(validated.credentialId))
      )
        throw new Error("credential reference not found");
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
      const invoke = (secret?: string) =>
        action({
          model: model.upstreamId,
          runtimeId,
          allowEnv,
          secretEnv: [runtimeEnv.authVar],
          environment: account
            ? { ...runtimeEnv.extra }
            : {
                ...runtimeEnv.extra,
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
        return publicProvider(
          repository.saveHealth(
            id,
            probeAccount(provider, options.accountProbe),
          ),
        );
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
