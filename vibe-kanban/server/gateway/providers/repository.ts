function parseJson(value: string | null) {
  return value ? JSON.parse(value) : null;
}

function providerRow(row: any) {
  return {
    id: row.id,
    name: row.name,
    protocol: row.protocol,
    baseUrl: row.base_url,
    credentialId: row.credential_id,
    timeoutMs: row.timeout_ms,
    runtimeEnv: parseJson(row.runtime_env) || undefined,
    enabled: Boolean(row.enabled),
    health: {
      status: row.health_status,
      ...(row.health_checked_at ? { checkedAt: row.health_checked_at } : {}),
      ...(row.health_latency_ms !== null
        ? { latencyMs: row.health_latency_ms }
        : {}),
      ...(row.health_error ? { error: row.health_error } : {}),
    },
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function modelRow(row: any) {
  return {
    id: row.id,
    providerId: row.provider_id,
    upstreamId: row.upstream_id,
    displayName: row.display_name,
    capabilities: parseJson(row.capabilities),
    pricing: parseJson(row.pricing),
    enabled: Boolean(row.enabled),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function routeRow(row: any) {
  return {
    id: row.id,
    name: row.name,
    modelId: row.model_id,
    description: row.description,
    enabled: Boolean(row.enabled),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function createProviderRepository(db: any) {
  const provider = (id: string) => {
    const row = db
      .prepare("SELECT * FROM gateway_providers WHERE id = ?")
      .get(id);
    return row ? providerRow(row) : null;
  };
  const model = (id: string) => {
    const row = db.prepare("SELECT * FROM gateway_models WHERE id = ?").get(id);
    return row ? modelRow(row) : null;
  };
  const route = (id: string) => {
    const row = db.prepare("SELECT * FROM gateway_routes WHERE id = ?").get(id);
    return row ? routeRow(row) : null;
  };
  return {
    listProviders: () =>
      db
        .prepare("SELECT * FROM gateway_providers ORDER BY name COLLATE NOCASE")
        .all()
        .map(providerRow),
    provider,
    saveProvider(value: any) {
      const at = new Date().toISOString();
      db.prepare(
        `INSERT INTO gateway_providers(id,name,protocol,base_url,credential_id,timeout_ms,runtime_env,enabled,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)
        ON CONFLICT(id) DO UPDATE SET name=excluded.name,protocol=excluded.protocol,base_url=excluded.base_url,credential_id=excluded.credential_id,timeout_ms=excluded.timeout_ms,runtime_env=excluded.runtime_env,enabled=excluded.enabled,health_status='unknown',health_checked_at=NULL,health_latency_ms=NULL,health_error='',updated_at=excluded.updated_at`,
      ).run(
        value.id,
        value.name,
        value.protocol,
        value.baseUrl,
        value.credentialId || null,
        value.timeoutMs,
        JSON.stringify(value.runtimeEnv || {}),
        value.enabled ? 1 : 0,
        at,
        at,
      );
      return provider(value.id);
    },
    deleteProvider(id: string) {
      return Boolean(
        db.prepare("DELETE FROM gateway_providers WHERE id = ?").run(id)
          .changes,
      );
    },
    saveHealth(id: string, health: any) {
      db.prepare(
        "UPDATE gateway_providers SET health_status=?, health_checked_at=?, health_latency_ms=?, health_error=?, updated_at=? WHERE id=?",
      ).run(
        health.status,
        health.checkedAt,
        health.latencyMs ?? null,
        health.error || "",
        new Date().toISOString(),
        id,
      );
      return provider(id);
    },
    listModels: () =>
      db
        .prepare(
          "SELECT * FROM gateway_models ORDER BY display_name COLLATE NOCASE",
        )
        .all()
        .map(modelRow),
    model,
    saveModel(value: any) {
      const at = new Date().toISOString();
      db.prepare(
        `INSERT INTO gateway_models(id,provider_id,upstream_id,display_name,capabilities,pricing,enabled,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?)
        ON CONFLICT(id) DO UPDATE SET provider_id=excluded.provider_id,upstream_id=excluded.upstream_id,display_name=excluded.display_name,capabilities=excluded.capabilities,pricing=excluded.pricing,enabled=excluded.enabled,updated_at=excluded.updated_at`,
      ).run(
        value.id,
        value.providerId,
        value.upstreamId,
        value.displayName,
        JSON.stringify(value.capabilities),
        value.pricing ? JSON.stringify(value.pricing) : null,
        value.enabled ? 1 : 0,
        at,
        at,
      );
      return model(value.id);
    },
    deleteModel(id: string) {
      return Boolean(
        db.prepare("DELETE FROM gateway_models WHERE id = ?").run(id).changes,
      );
    },
    listRoutes: () =>
      db
        .prepare("SELECT * FROM gateway_routes ORDER BY name COLLATE NOCASE")
        .all()
        .map(routeRow),
    route,
    saveRoute(value: any) {
      const at = new Date().toISOString();
      db.prepare(
        `INSERT INTO gateway_routes(id,name,model_id,description,enabled,created_at,updated_at) VALUES (?,?,?,?,?,?,?)
        ON CONFLICT(id) DO UPDATE SET name=excluded.name,model_id=excluded.model_id,description=excluded.description,enabled=excluded.enabled,updated_at=excluded.updated_at`,
      ).run(
        value.id,
        value.name,
        value.modelId,
        value.description || "",
        value.enabled ? 1 : 0,
        at,
        at,
      );
      return route(value.id);
    },
    deleteRoute(id: string) {
      return Boolean(
        db.prepare("DELETE FROM gateway_routes WHERE id = ?").run(id).changes,
      );
    },
  };
}
