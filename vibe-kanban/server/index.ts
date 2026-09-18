import { createServer } from "node:http";
import { join, resolve } from "node:path";
import express from "express";
import { Server as SocketServer } from "socket.io";
import { createApiRouter } from "./api.ts";
import { configureHttp, handleHttpError } from "./http.ts";
import { watchWorkspaceFiles } from "./watchers.ts";
import { readNetworkConfig, resolveServerHost } from "./security/config.ts";
import { createSecurity } from "./security/index.ts";
import { createProviderRegistry } from "./gateway/providers/service.ts";
import { createProviderRouter } from "./gateway/providers/router.ts";
import { createGatewayPersistence } from "./gateway/persistence/service.ts";
import { createGatewayPersistenceRouter } from "./gateway/persistence/router.ts";
import { createRuntimeManager } from "./gateway/runtimes/service.ts";
import { createRuntimeRouter } from "./gateway/runtimes/router.ts";
import { createRoutingService } from "./gateway/routing/service.ts";
import { createRoutingRouter } from "./gateway/routing/router.ts";
import { createProxyService } from "./gateway/proxy/service.ts";
import { createProxyRouter } from "./gateway/proxy/router.ts";
import { createDispatchService } from "./gateway/dispatch/service.ts";
import { createDispatchRouter } from "./gateway/dispatch/router.ts";
import { createOperationsService } from "./gateway/operations/service.ts";
import { createOperationsRouter } from "./gateway/operations/router.ts";
import { logger } from "./logging.ts";

export function startServer(args: Record<string, any>, deps: Record<string, any>) {
  const db = deps.openDb();
  const initialNetworkConfig = readNetworkConfig(db, deps.setting);
  const host = resolveServerHost(args.host, initialNetworkConfig);
  const port = Number(args.port || 8765);
  deps.migrateLegacyWorkflow();
  const databasePath = deps.dbPath();
  const dist = join(resolve(deps.skillRoot, "assets"), "dist");
  let lastEventId = Number(db.prepare("SELECT COALESCE(MAX(id), 0) AS id FROM ticket_events").get().id);
  let io: SocketServer;

  const emitNewEvents = (source: string) => {
    try {
      for (const event of deps.activityAfter(db, lastEventId)) {
        lastEventId = event.id;
        io.emit("tickets:changed", { ...event, source, updated_at: event.created_at });
      }
    } catch (error) {
      logger.error("event poll failed", { source, error: error instanceof Error ? error.message : String(error) });
    }
  };

  const suppressed = new Map<string, number>();
  const known = deps.knownWorkspaceEntries();
  const emitWorkspace = (kind: string, source: string) => io.emit("workspace:changed", { kind, source, at: deps.now() });
  const notifyWorkspace = (kind: string, name?: string) => {
    const prefix = kind === "workflow" ? "workflow" : kind === "instructions" ? "instruction" : "skill";
    if (name) suppressed.set(`${prefix}:${name}`, Date.now() + 1500);
    if (kind !== "instructions") {
      known.clear();
      for (const id of deps.knownWorkspaceEntries()) known.add(id);
    }
    emitWorkspace(kind, "api");
  };

  const app = express();
  // The previous HTTP layer parsed every request body as JSON regardless of Content-Type.
  app.use(express.json({ limit: "1mb", type: "*/*" }));
  app.use((req, _res, next) => {
    if (req.body === undefined) req.body = {};
    next();
  });
  const security = createSecurity({ db, setting: deps.setting, setSetting: deps.setSetting });
  app.use("/api", security.publicRouter);
  app.use("/api", security.protectedRouter);
  const providerRegistry = createProviderRegistry(db, security.vault);
  let dispatch: any; let operations: any;
  const gatewayPersistence = createGatewayPersistence(db, (event) => io?.emit("gateway:event", event), (run,usage) => operations?.enforceUsage(run,usage));
  const runtimeManager = createRuntimeManager(gatewayPersistence, {
    withLaunchConfig: (input, action) => providerRegistry.withRuntimeConfig(input.model, input.runtimeId, action),
    // Configured providers that nothing routed to would otherwise be invisible: the agent quietly uses its own settings.
    unroutedNotice: () => {
      const registry = providerRegistry.list();
      if (!registry.providers.some((provider: any) => provider.enabled)) return null;
      const reachable = registry.models.some((model: any) => model.enabled) || registry.routes.some((route: any) => route.enabled);
      return reachable
        ? "No model or route was selected, so this run used the agent's own configuration instead of a configured provider."
        : "No provider was applied: the configured providers have no enabled model, so this run used the agent's own configuration.";
    },
    onHeartbeat: (session) => dispatch?.heartbeatRun(session.runId),
  });
  const routing = createRoutingService(db, providerRegistry, runtimeManager);
  operations = createOperationsService(db, gatewayPersistence, providerRegistry);
  const proxy = createProxyService(providerRegistry, routing, gatewayPersistence, { operations });
  dispatch = createDispatchService({ db, deps, persistence: gatewayPersistence, runtimes: runtimeManager, routing, registry: providerRegistry, operations });
  app.use("/api", createProviderRouter(providerRegistry));
  app.use("/api", createGatewayPersistenceRouter(gatewayPersistence));
  app.use("/api", createRuntimeRouter(runtimeManager));
  app.use("/api", createRoutingRouter(routing));
  app.use("/api", createDispatchRouter(dispatch));
  app.use("/api", createOperationsRouter(operations));
  app.use("/api", createApiRouter(deps, { db, notify: () => emitNewEvents("api"), notifyWorkspace }));
  // OpenAI-compatible proxy routes inherit the same boundary before their implementation is mounted.
  app.use("/v1", security.protect, createProxyRouter(proxy));
  configureHttp(app, dist);
  app.use(handleHttpError);
  const server = createServer(app);
  io = new SocketServer(server, {
    cors: {
      origin(origin, callback) {
        if (!origin || !security.config.lanEnabled || security.config.allowedOrigins.includes(origin)) return callback(null, true);
        try { new URL(origin); callback(null, true); } catch { callback(new Error("origin is not allowed"), false); }
      },
      credentials: true,
    },
  });
  io.use((socket, next) => {
    const origin = socket.handshake.headers.origin;
    if (security.config.lanEnabled && origin) {
      try {
        const originHost = new URL(origin).host.toLowerCase();
        const requestHost = String(socket.handshake.headers.host || "").toLowerCase();
        if (originHost !== requestHost && !security.config.allowedOrigins.includes(origin)) return next(new Error("origin is not allowed"));
      } catch {
        return next(new Error("origin is not allowed"));
      }
    }
    const session = security.auth.authenticateSocket(socket.handshake.headers as Record<string, string | string[] | undefined>);
    if (!session) return next(new Error("authentication required"));
    socket.data.gatewaySession = session;
    next();
  });
  io.on("connection", (socket) => {
    socket.emit("tickets:ready", { connected: true });
    socket.on("gateway:catch-up", (request: { runId?: string; after?: number }, acknowledge?: (events: unknown[]) => void) => {
      try {
        const events = request?.runId ? gatewayPersistence.events(request.runId, Number(request.after) || 0, 1000) : [];
        if (acknowledge) acknowledge(events);
        else socket.emit("gateway:catch-up", { runId: request?.runId, events });
      } catch (error) {
        socket.emit("gateway:error", { message: "Gateway catch-up failed" });
        logger.error("gateway catch-up failed", { runId: request?.runId, error: error instanceof Error ? error.message : String(error) });
      }
    });
  });
  gatewayPersistence.recover();

  const poll = setInterval(() => emitNewEvents("sqlite"), 500);
  const dispatchPoll = setInterval(() => { void dispatch.pump().catch((error: unknown) => logger.error("dispatch pump failed", { error: error instanceof Error ? error.message : String(error) })); }, 1000);
  const closeWatchers = watchWorkspaceFiles({
    agentsDir: deps.agentsDir,
    workspaceRoot: deps.workspaceRoot,
    instructionFiles: deps.INSTRUCTION_FILES,
    suppressed,
    known,
    emitWorkspace,
    classifyDiskChange: deps.classifyDiskChange,
    recordWorkspaceRevision: deps.recordWorkspaceRevision,
    db,
    toPosix: deps.toPosix,
  });
  server.on("close", () => {
    clearInterval(poll);
    clearInterval(dispatchPoll);
    closeWatchers();
    void runtimeManager.close();
  });

  process.on("uncaughtException", (error) => logger.error("uncaught exception", { error: error.stack || error.message }));
  process.on("unhandledRejection", (reason) => logger.error("unhandled rejection", { reason: reason instanceof Error ? reason.stack : String(reason) }));
  server.on("error", (error) => {
    logger.error("cannot listen", { host, port, error: error.message });
    process.exit(1);
  });
  server.listen(port, host, () => {
    const address = server.address();
    console.log(`Vibe Kanban running at http://${host}:${typeof address === "object" && address ? address.port : port}`);
    console.log(`SQLite database: ${databasePath}`);
  });
}
