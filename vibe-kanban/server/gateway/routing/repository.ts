const parse = (value: string) => JSON.parse(value || "{}");
const row = (value: any) =>
  value
    ? {
        id: value.id,
        name: value.name,
        strategy: value.strategy,
        targets: parse(value.targets),
        requirements: parse(value.requirements),
        maxEstimatedCostUsd: value.max_estimated_cost_usd,
        maxConcurrency: value.max_concurrency,
        enabled: Boolean(value.enabled),
        createdAt: value.created_at,
        updatedAt: value.updated_at,
      }
    : null;

export function createPolicyRepository(db: any) {
  return {
    list() {
      return db
        .prepare("SELECT * FROM gateway_policies ORDER BY name COLLATE NOCASE")
        .all()
        .map(row);
    },
    get(id: string) {
      return row(
        db.prepare("SELECT * FROM gateway_policies WHERE id=?").get(id),
      );
    },
    save(value: any) {
      const at = new Date().toISOString();
      db.prepare(
        "INSERT INTO gateway_policies(id,name,strategy,targets,requirements,max_estimated_cost_usd,max_concurrency,enabled,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET name=excluded.name,strategy=excluded.strategy,targets=excluded.targets,requirements=excluded.requirements,max_estimated_cost_usd=excluded.max_estimated_cost_usd,max_concurrency=excluded.max_concurrency,enabled=excluded.enabled,updated_at=excluded.updated_at",
      ).run(
        value.id,
        value.name,
        value.strategy,
        JSON.stringify(value.targets),
        JSON.stringify(value.requirements || {}),
        value.maxEstimatedCostUsd ?? null,
        value.maxConcurrency ?? null,
        value.enabled ? 1 : 0,
        at,
        at,
      );
      return this.get(value.id);
    },
    remove(id: string) {
      return Boolean(
        db.prepare("DELETE FROM gateway_policies WHERE id=?").run(id).changes,
      );
    },
    /**
     * What each target has actually done lately, so a policy can prefer what works here rather than what looks best on
     * paper. Runs that a person cancelled are left out: they say nothing about the target.
     */
    outcomes(limit = 300) {
      const rows = db
        .prepare(
          `SELECT COALESCE(r.model_id, s.runtime_id) AS target,
        COUNT(*) AS runs,
        SUM(CASE WHEN r.status='failed' THEN 1 ELSE 0 END) AS failures,
        AVG(COALESCE(u.estimated_cost_usd,0)) AS avgCostUsd,
        AVG(COALESCE(u.latency_ms,0)) AS avgLatencyMs
      FROM (SELECT * FROM gateway_runs WHERE status IN ('completed','failed') ORDER BY created_at DESC LIMIT ?) r
      LEFT JOIN gateway_agent_sessions s ON s.run_id = r.id
      LEFT JOIN gateway_usage u ON u.run_id = r.id
      GROUP BY target`,
        )
        .all(limit) as any[];
      const outcomes: Record<
        string,
        {
          runs: number;
          failures: number;
          successRate: number;
          avgCostUsd: number;
          avgLatencyMs: number;
        }
      > = {};
      for (const item of rows) {
        if (!item.target) continue;
        const runs = Number(item.runs || 0);
        const failures = Number(item.failures || 0);
        outcomes[item.target] = {
          runs,
          failures,
          successRate: runs ? (runs - failures) / runs : 0,
          avgCostUsd: Number(item.avgCostUsd || 0),
          avgLatencyMs: Number(item.avgLatencyMs || 0),
        };
      }
      return outcomes;
    },
    decisions(policyId?: string) {
      const clause = policyId
        ? " WHERE json_extract(payload,'$.policyId')=?"
        : "";
      return db
        .prepare(
          `SELECT run_id AS runId,sequence,payload,created_at AS createdAt FROM gateway_run_events${clause} ${clause ? "AND" : "WHERE"} type='route.selected' ORDER BY id DESC LIMIT 100`,
        )
        .all(...(policyId ? [policyId] : []))
        .map((item: any) => ({ ...item, payload: parse(item.payload) }));
    },
  };
}
