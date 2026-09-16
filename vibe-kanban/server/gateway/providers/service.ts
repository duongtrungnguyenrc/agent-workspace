import { probeProvider } from "./health.ts";
import { createProviderRepository } from "./repository.ts";
import { validateModelInput, validateProviderInput, validateRouteInput } from "./validation.ts";

export function createProviderRegistry(db: any, vault: any, options: { fetcher?: typeof fetch } = {}) {
  const repository = createProviderRepository(db);
  const credentialMap = () => new Map(vault.list().map((item: any) => [item.id, item]));
  const publicProvider = (provider: any) => {
    const credential = provider.credentialId ? credentialMap().get(provider.credentialId) : null;
    const { credentialId, ...safe } = provider;
    return { ...safe, credentialRef: credential || (credentialId ? { id: credentialId, label: "Unavailable credential", present: false, version: 0, hint: "", createdAt: "", updatedAt: "" } : undefined) };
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
    list() { return { providers: repository.listProviders().map(publicProvider), models: repository.listModels(), routes: repository.listRoutes() }; },
    provider(id: string) { return publicProvider(requireProvider(id)); },
    saveProvider(input: Record<string, unknown>, id?: string) {
      const current = id ? requireProvider(id) : null;
      const validated = validateProviderInput({ ...(current || {}), ...input, id: id || input.id });
      if (validated.credentialId && !credentialMap().has(String(validated.credentialId))) throw new Error("credential reference not found");
      return publicProvider(repository.saveProvider(validated));
    },
    deleteProvider(id: string) { if (!repository.deleteProvider(id)) throw new Error("provider not found"); return { deleted: true, id }; },
    saveModel(input: Record<string, unknown>, id?: string) {
      const current = id ? requireModel(id) : null;
      const validated = validateModelInput({ ...(current || {}), ...input, id: id || input.id });
      requireProvider(String(validated.providerId));
      if (!id && repository.route(String(validated.id))) throw new Error("model id conflicts with an existing route alias");
      return repository.saveModel(validated);
    },
    deleteModel(id: string) { if (!repository.deleteModel(id)) throw new Error("model not found"); return { deleted: true, id }; },
    saveRoute(input: Record<string, unknown>, id?: string) {
      const current = id ? repository.route(id) : null;
      if (id && !current) throw new Error("route alias not found");
      const validated = validateRouteInput({ ...(current || {}), ...input, id: id || input.id });
      requireModel(String(validated.modelId));
      if (!id && repository.model(String(validated.id))) throw new Error("route alias conflicts with an existing model id");
      return repository.saveRoute(validated);
    },
    deleteRoute(id: string) { if (!repository.deleteRoute(id)) throw new Error("route alias not found"); return { deleted: true, id }; },
    resolve(name: string) {
      const direct = repository.model(name);
      const route = direct ? null : repository.route(name);
      if (route && !route.enabled) throw new Error("route alias is disabled");
      const model = direct || (route ? requireModel(route.modelId) : null);
      if (!model) throw new Error("model or route alias not found");
      const provider = requireProvider(model.providerId);
      if (!model.enabled || !provider.enabled) throw new Error("selected model or provider is disabled");
      return { requested: name, route: route || undefined, model, provider: publicProvider(provider) };
    },
    async withRuntimeConfig(name: string, runtimeId: string, action: (config: { model: string; environment: Record<string, string> }) => Promise<any> | any) {
      const direct = repository.model(name);
      const route = direct ? null : repository.route(name);
      const model = direct || (route ? requireModel(route.modelId) : null);
      if (!model) throw new Error("model or route alias not found");
      const provider = requireProvider(model.providerId);
      if (!model.enabled || !provider.enabled || (route && !route.enabled)) throw new Error("selected model or provider is disabled");
      const baseKey = runtimeId === "claude-code" ? "ANTHROPIC_BASE_URL" : "OPENAI_BASE_URL";
      const secretKey = runtimeId === "claude-code" ? "ANTHROPIC_API_KEY" : "OPENAI_API_KEY";
      const invoke = (secret?: string) => action({ model: model.upstreamId, environment: { [baseKey]: provider.baseUrl, ...(secret ? { [secretKey]: secret } : {}) } });
      return provider.credentialId ? vault.withCredential(provider.credentialId, invoke) : invoke();
    },
    async withProxyConfig(name: string, action: (config: any) => Promise<any> | any) {
      const direct = repository.model(name); const route = direct ? null : repository.route(name); const model = direct || (route ? requireModel(route.modelId) : null);
      if (!model) throw new Error("model or route alias not found"); const provider=requireProvider(model.providerId); if(!model.enabled||!provider.enabled||(route&&!route.enabled))throw new Error("selected model or provider is disabled");
      const invoke=(secret?:string)=>action({protocol:provider.protocol,baseUrl:provider.baseUrl,secret,upstreamId:model.upstreamId,timeoutMs:provider.timeoutMs,model,provider:publicProvider(provider)});
      return provider.credentialId?vault.withCredential(provider.credentialId,invoke):invoke();
    },
    async health(id: string) {
      const provider = requireProvider(id);
      const run = (secret: string | null) => probeProvider(provider, secret, options.fetcher);
      let result;
      try {
        result = provider.credentialId ? await vault.withCredential(provider.credentialId, run) : await run(null);
      } catch {
        result = { status: "unavailable", checkedAt: new Date().toISOString(), latencyMs: 0, error: "configured credential is unavailable" };
      }
      return publicProvider(repository.saveHealth(id, result));
    },
  };
}
