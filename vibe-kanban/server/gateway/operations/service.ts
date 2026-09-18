import { randomUUID } from "node:crypto";
import { recordAudit, listAudit } from "../../security/audit.ts";

const now = () => new Date().toISOString();

export function createOperationsService(
  db: any,
  persistence: any,
  registry: any,
) {
  const limit = (row: any) =>
    row
      ? {
          id: row.id,
          scopeType: row.scope_type,
          scopeId: row.scope_id,
          budgetUsd: row.budget_usd,
          maxConcurrency: row.max_concurrency,
          timeoutMs: row.timeout_ms,
          maxRetries: row.max_retries,
          retentionDays: row.retention_days,
          enabled: Boolean(row.enabled),
          createdAt: row.created_at,
          updatedAt: row.updated_at,
        }
      : null;
  const listLimits = () =>
    db
      .prepare("SELECT * FROM gateway_limits ORDER BY scope_type,scope_id")
      .all()
      .map(limit);
  const matching = (context: any) =>
    listLimits()
      .filter(
        (item: any) =>
          item.enabled &&
          (item.scopeType === "global" ||
            item.scopeId === context[`${item.scopeType}Id`]),
      )
      .sort(
        (a: any, b: any) =>
          (a.scopeType === "global" ? 1 : 0) -
          (b.scopeType === "global" ? 1 : 0),
      );
  const audit = (action: string, status: string, detail: any) =>
    recordAudit(db, { action, status, detail });
  const settings = (context: any) => {
    const items = matching(context);
    const value: any = {};
    for (const key of [
      "budgetUsd",
      "maxConcurrency",
      "timeoutMs",
      "maxRetries",
      "retentionDays",
    ]) {
      const configured = items
        .map((item: any) => item[key])
        .filter((item: any) => item !== null);
      value[key] = configured.length
        ? Math.min(...configured.map(Number))
        : null;
    }
    return value;
  };

  function totals(where = "", params: any[] = []) {
    return db
      .prepare(
        `SELECT COALESCE(SUM(usage.input_tokens),0) AS inputTokens,COALESCE(SUM(usage.output_tokens),0) AS outputTokens,COALESCE(SUM(usage.total_tokens),0) AS totalTokens,COALESCE(SUM(usage.estimated_cost_usd),0) AS estimatedCostUsd,COALESCE(AVG(usage.latency_ms),0) AS averageLatencyMs,COUNT(usage.run_id) AS meteredRuns FROM gateway_usage usage JOIN gateway_runs run ON run.id=usage.run_id ${where}`,
      )
      .get(...params);
  }

  function totalsForLimit(item: any) {
    if (["provider", "model", "runtime"].includes(item.scopeType))
      return totals(`WHERE run.${item.scopeType}_id=?`, [item.scopeId]);
    if (item.scopeType === "policy")
      return totals(
        "WHERE EXISTS (SELECT 1 FROM gateway_run_events event WHERE event.run_id=run.id AND event.type='route.selected' AND json_extract(event.payload,'$.policyId')=?)",
        [item.scopeId],
      );
    return totals();
  }

  function assertAllowed(
    context: any,
    options: { skipConcurrency?: boolean } = {},
  ) {
    for (const item of matching(context)) {
      const usage = totalsForLimit(item);
      if (
        item.budgetUsd !== null &&
        Number(usage.estimatedCostUsd) >= item.budgetUsd
      ) {
        const reason = `${item.scopeType} budget of $${item.budgetUsd} is exhausted`;
        audit("limit.rejected", "failed", {
          reason,
          limitId: item.id,
          context,
        });
        throw Object.assign(new Error(reason), { code: "budget_exceeded" });
      }
      if (item.maxConcurrency !== null && !options.skipConcurrency) {
        const field = ["provider", "model", "runtime"].includes(item.scopeType)
          ? `${item.scopeType}_id`
          : null;
        const exclude = context.runId ? " AND run.id<>?" : "";
        const excludeParams = context.runId ? [context.runId] : [];
        const executing =
          "(run.status IN ('connecting','streaming','starting','running','waiting_for_input','stopping') OR EXISTS (SELECT 1 FROM gateway_execution_leases lease WHERE lease.run_id=run.id AND lease.state='running'))";
        const active = field
          ? Number(
              db
                .prepare(
                  `SELECT COUNT(*) AS count FROM gateway_runs run WHERE ${executing} AND run.${field}=?${exclude}`,
                )
                .get(item.scopeId, ...excludeParams).count,
            )
          : item.scopeType === "policy"
            ? Number(
                db
                  .prepare(
                    `SELECT COUNT(DISTINCT run.id) AS count FROM gateway_runs run JOIN gateway_run_events event ON event.run_id=run.id AND event.type='route.selected' WHERE ${executing} AND json_extract(event.payload,'$.policyId')=?${exclude}`,
                  )
                  .get(item.scopeId, ...excludeParams).count,
              )
            : Number(
                db
                  .prepare(
                    `SELECT COUNT(*) AS count FROM gateway_runs run WHERE ${executing}${exclude}`,
                  )
                  .get(...excludeParams).count,
              );
        if (active >= item.maxConcurrency) {
          const reason = `${item.scopeType} concurrency limit of ${item.maxConcurrency} reached`;
          audit("limit.rejected", "failed", {
            reason,
            limitId: item.id,
            context,
          });
          throw Object.assign(new Error(reason), {
            code: "concurrency_exceeded",
          });
        }
      }
    }
  }

  return {
    listLimits,
    settings,
    saveLimit(input: any, id?: string) {
      const value = {
        ...input,
        id: id || input.id || randomUUID(),
        scopeType: input.scopeType || "global",
        scopeId:
          input.scopeType === "global" ? "" : String(input.scopeId || ""),
      };
      if (
        !["global", "provider", "model", "runtime", "policy"].includes(
          value.scopeType,
        )
      )
        throw new Error("invalid limit scope");
      if (value.scopeType !== "global" && !value.scopeId)
        throw new Error("scoped limit requires scopeId");
      for (const key of [
        "budgetUsd",
        "maxConcurrency",
        "timeoutMs",
        "maxRetries",
        "retentionDays",
      ])
        if (
          value[key] !== undefined &&
          value[key] !== null &&
          (!Number.isFinite(Number(value[key])) || Number(value[key]) < 0)
        )
          throw new Error(`${key} must be non-negative`);
      const at = now();
      db.prepare(
        "INSERT INTO gateway_limits(id,scope_type,scope_id,budget_usd,max_concurrency,timeout_ms,max_retries,retention_days,enabled,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(scope_type,scope_id) DO UPDATE SET budget_usd=excluded.budget_usd,max_concurrency=excluded.max_concurrency,timeout_ms=excluded.timeout_ms,max_retries=excluded.max_retries,retention_days=excluded.retention_days,enabled=excluded.enabled,updated_at=excluded.updated_at",
      ).run(
        value.id,
        value.scopeType,
        value.scopeId,
        value.budgetUsd ?? null,
        value.maxConcurrency ?? null,
        value.timeoutMs ?? null,
        value.maxRetries ?? null,
        value.retentionDays ?? null,
        value.enabled === false ? 0 : 1,
        at,
        at,
      );
      audit("limit.saved", "success", {
        scopeType: value.scopeType,
        scopeId: value.scopeId,
      });
      return limit(
        db
          .prepare(
            "SELECT * FROM gateway_limits WHERE scope_type=? AND scope_id=?",
          )
          .get(value.scopeType, value.scopeId),
      );
    },
    removeLimit(id: string) {
      const result = db
        .prepare("DELETE FROM gateway_limits WHERE id=?")
        .run(id);
      if (!result.changes) throw new Error("limit not found");
      audit("limit.deleted", "success", { id });
      return { deleted: true, id };
    },
    assertAllowed,
    enforceUsage(run: any, _usage: any) {
      const route = db
        .prepare(
          "SELECT payload FROM gateway_run_events WHERE run_id=? AND type='route.selected' ORDER BY sequence DESC LIMIT 1",
        )
        .get(run.id) as any;
      const policyId = route
        ? JSON.parse(route.payload || "{}").policyId
        : undefined;
      for (const item of matching({
        providerId: run.providerId,
        modelId: run.modelId,
        runtimeId: run.runtimeId,
        policyId,
      })) {
        if (item.budgetUsd === null) continue;
        const aggregate = totalsForLimit(item);
        if (Number(aggregate.estimatedCostUsd) < item.budgetUsd) continue;
        const exists = db
          .prepare(
            "SELECT 1 FROM gateway_run_events WHERE run_id=? AND type='limit.exceeded' AND json_extract(payload,'$.limitId')=?",
          )
          .get(run.id, item.id);
        if (exists) continue;
        const reason = `${item.scopeType} budget of $${item.budgetUsd} exceeded`;
        audit("limit.exceeded", "failed", {
          reason,
          limitId: item.id,
          runId: run.id,
        });
        persistence.appendEvent(run.id, "limit.exceeded", {
          reason,
          limitId: item.id,
        });
        persistence.cancelRun(run.id);
      }
    },
    recordExceeded(detail: any) {
      audit("limit.exceeded", "failed", detail);
    },
    summary() {
      const registryValue = registry.list();
      const states = db
        .prepare(
          "SELECT status,COUNT(*) AS count FROM gateway_runs GROUP BY status",
        )
        .all();
      const errors = db
        .prepare(
          "SELECT run_id AS runId,sequence,payload,created_at AS createdAt FROM gateway_run_events WHERE type='run.error' ORDER BY id DESC LIMIT 25",
        )
        .all()
        .map((row: any) => ({
          ...row,
          payload: JSON.parse(row.payload || "{}"),
        }));
      const routes = db
        .prepare(
          "SELECT run_id AS runId,sequence,payload,created_at AS createdAt FROM gateway_run_events WHERE type='route.selected' ORDER BY id DESC LIMIT 25",
        )
        .all()
        .map((row: any) => ({
          ...row,
          payload: JSON.parse(row.payload || "{}"),
        }));
      const active = db
        .prepare(
          "SELECT session.id,session.run_id AS runId,session.runtime_id AS runtimeId,session.status,session.workspace_id AS workspaceId,run.ticket_id AS ticketId,run.model_id AS modelId,run.route_id AS routeId,session.last_seen_at AS lastSeenAt FROM gateway_agent_sessions session JOIN gateway_runs run ON run.id=session.run_id WHERE session.status NOT IN ('completed','failed','cancelled','orphaned') ORDER BY session.last_seen_at DESC",
        )
        .all();
      const breakdown = (field: string) =>
        db
          .prepare(
            `SELECT COALESCE(run.${field},'unassigned') AS id,COUNT(run.id) AS runs,COALESCE(SUM(usage.total_tokens),0) AS totalTokens,COALESCE(SUM(usage.estimated_cost_usd),0) AS estimatedCostUsd,COALESCE(AVG(usage.latency_ms),0) AS averageLatencyMs FROM gateway_runs run LEFT JOIN gateway_usage usage ON usage.run_id=run.id GROUP BY COALESCE(run.${field},'unassigned') ORDER BY estimatedCostUsd DESC`,
          )
          .all();
      const retries = Number(
        db
          .prepare(
            "SELECT COUNT(*) AS count FROM gateway_runs WHERE retry_of IS NOT NULL",
          )
          .get().count,
      );
      const tools = Number(
        db.prepare("SELECT COUNT(*) AS count FROM gateway_tool_activity").get()
          .count,
      );
      return {
        totals: { ...totals(), retries, toolActivities: tools },
        states,
        breakdowns: {
          providers: breakdown("provider_id"),
          models: breakdown("model_id"),
          runtimes: breakdown("runtime_id"),
          tickets: breakdown("ticket_id"),
          conversations: breakdown("conversation_id"),
        },
        providers: registryValue.providers.map((provider: any) => ({
          id: provider.id,
          name: provider.name,
          health: provider.health,
        })),
        active,
        errors,
        routes,
        limits: listLimits(),
        audit: listAudit(db, 50),
      };
    },
    cancelRun(id: string) {
      const run = persistence.cancelRun(id);
      audit("run.cancelled", "success", { runId: id });
      return run;
    },
    retentionPreview(days: number) {
      const cutoff = new Date(
        Date.now() - Math.max(1, days) * 86_400_000,
      ).toISOString();
      return db
        .prepare(
          "SELECT COUNT(*) AS count FROM gateway_conversations WHERE EXISTS (SELECT 1 FROM gateway_runs old WHERE old.conversation_id=gateway_conversations.id AND old.created_at<?) AND NOT EXISTS (SELECT 1 FROM gateway_runs keep WHERE keep.conversation_id=gateway_conversations.id AND (keep.created_at>=? OR keep.status NOT IN ('completed','failed','cancelled')))",
        )
        .get(cutoff, cutoff);
    },
    applyRetention(days: number) {
      const cutoff = new Date(
        Date.now() - Math.max(1, days) * 86_400_000,
      ).toISOString();
      const result = db
        .prepare(
          "DELETE FROM gateway_conversations WHERE EXISTS (SELECT 1 FROM gateway_runs old WHERE old.conversation_id=gateway_conversations.id AND old.created_at<?) AND NOT EXISTS (SELECT 1 FROM gateway_runs keep WHERE keep.conversation_id=gateway_conversations.id AND (keep.created_at>=? OR keep.status NOT IN ('completed','failed','cancelled')))",
        )
        .run(cutoff, cutoff);
      audit("retention.applied", "success", {
        days,
        conversations: result.changes,
      });
      return { deletedConversations: result.changes };
    },
  };
}
