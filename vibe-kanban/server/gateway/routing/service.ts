import { randomUUID } from "node:crypto";
import { evaluateRouting } from "./evaluator.ts";
import { createPolicyRepository } from "./repository.ts";

export function createRoutingService(db: any, registry: any, runtimes: any) {
  const repository = createPolicyRepository(db);
  const validate = (input: any, id?: string) => {
    const value = { ...input, id: id || input.id || randomUUID() };
    if (!String(value.name || "").trim())
      throw new Error("policy name is required");
    if (
      !["fixed", "capability", "fallback", "weighted", "learned"].includes(
        value.strategy,
      )
    )
      throw new Error("invalid routing strategy");
    if (!Array.isArray(value.targets) || !value.targets.length)
      throw new Error("policy requires at least one target");
    const modelIds = new Set(
      registry.list().models.map((item: any) => item.id),
    );
    const runtimeIds = new Set(runtimes.list().map((item: any) => item.id));
    for (const target of value.targets) {
      if (Boolean(target.modelId) === Boolean(target.runtimeId))
        throw new Error(
          "policy target requires exactly one modelId or runtimeId",
        );
      if (target.modelId && !modelIds.has(target.modelId))
        throw new Error(`unknown model target: ${target.modelId}`);
      if (target.runtimeId && !runtimeIds.has(target.runtimeId))
        throw new Error(`unknown runtime target: ${target.runtimeId}`);
      if (
        target.weight !== undefined &&
        (!Number.isFinite(Number(target.weight)) || Number(target.weight) <= 0)
      )
        throw new Error("target weight must be positive");
    }
    for (const key of ["maxEstimatedCostUsd", "maxConcurrency"])
      if (
        value[key] !== undefined &&
        value[key] !== null &&
        (!Number.isFinite(Number(value[key])) || Number(value[key]) < 0)
      )
        throw new Error(`${key} must be non-negative`);
    return {
      ...value,
      name: String(value.name).trim(),
      requirements: value.requirements || {},
      enabled: value.enabled !== false,
    };
  };
  const candidates = (context: any = {}) => {
    const catalog = registry.list();
    const outcomes = repository.outcomes();
    const active = new Map(
      (context.active || []).map((item: any) => [
        item.id,
        Number(item.count || 0),
      ]),
    );
    const models = catalog.models.map((model: any) => {
      const provider = catalog.providers.find(
        (item: any) => item.id === model.providerId,
      );
      return {
        providerId: model.providerId,
        modelId: model.id,
        enabled: model.enabled && provider?.enabled,
        healthy: provider?.health.status !== "unavailable",
        available: true,
        active: active.get(model.id) || 0,
        capabilities: model.capabilities,
        estimatedCostUsd: context.estimatedCosts?.[model.id] || 0,
        outcome: outcomes[model.id],
      };
    });
    const runtimeValues = runtimes
      .list()
      .map((runtime: any) => ({
        runtimeId: runtime.id,
        enabled: true,
        healthy: runtime.available,
        available: runtime.available,
        active: active.get(runtime.id) || 0,
        capabilities: { tools: true, streaming: true },
        estimatedCostUsd: context.estimatedCosts?.[runtime.id] || 0,
        outcome: outcomes[runtime.id],
      }));
    return context.targetKind === "model"
      ? models
      : context.targetKind === "runtime"
        ? runtimeValues
        : [...models, ...runtimeValues];
  };
  return {
    repository,
    list: () => repository.list(),
    save(input: any, id?: string) {
      const current = id ? repository.get(id) : null;
      if (id && !current) throw new Error("routing policy not found");
      return repository.save(validate({ ...current, ...input }, id));
    },
    remove(id: string) {
      if (!repository.remove(id)) throw new Error("routing policy not found");
      return { deleted: true, id };
    },
    preview(input: any) {
      const policy = input.policyId
        ? repository.get(input.policyId)
        : validate(
            input.policy || {
              id: "preview",
              name: "Preview",
              strategy: "fixed",
              targets: [input.manual],
            },
          );
      if (!policy || !policy.enabled)
        throw new Error("routing policy not found or disabled");
      return evaluateRouting({
        policy,
        candidates: candidates(input),
        manual: input.manual,
        seed: input.seed,
      });
    },
    history: (id?: string) => repository.decisions(id),
  };
}
