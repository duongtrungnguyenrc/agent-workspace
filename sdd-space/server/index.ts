import { createServer } from "node:http";
import { join, resolve } from "node:path";
import express, { type ErrorRequestHandler } from "express";
import { Server as SocketServer } from "socket.io";
import { createApiRouter } from "./api.ts";
import { configureHttp, handleHttpError } from "./http.ts";
import { watchWorkspaceFiles } from "./watchers.ts";
import { readNetworkConfig, resolveServerHost } from "./security/config.ts";
import { createSecurity } from "./security/index.ts";
import { logger } from "./logging.ts";
import { invalidWorkflow } from "../sdd/application/validate-workflow.ts";
import { workflowValidationPath } from "../sdd/interfaces/workflow-validation.ts";

const workflowBodyError: ErrorRequestHandler = (error, req, res, next) => {
  if (req.path !== `/api${workflowValidationPath}` || req.method !== "POST") {
    return next(error);
  }
  if (error.type === "entity.parse.failed") {
    return res.status(400).json(invalidWorkflow("Workflow definition must be valid JSON"));
  }
  if (error.type === "entity.too.large") {
    return res.status(413).json(invalidWorkflow("Workflow definition exceeds the request body limit"));
  }
  next(error);
};

export function startServer(args: Record<string, any>, deps: Record<string, any>) {
  const db = deps.openDb();
  const initialNetworkConfig = readNetworkConfig(db, deps.setting);
  const host = resolveServerHost(args.host, initialNetworkConfig);
  const port = Number(args.port || 8765);
  deps.migrateJsonWorkflow();
  const databasePath = deps.dbPath();
  const dist = join(resolve(deps.skillRoot, "assets"), "dist");
  let lastEventId = Number(db.prepare("SELECT COALESCE(MAX(id), 0) AS id FROM ticket_events").get().id);
  let io: SocketServer;

  const emitNewEvents = (source: string) => {
    try {
      for (const event of deps.activityAfter(db, lastEventId)) {
        lastEventId = event.id;
        io.emit("tickets:changed", {
          ...event,
          source,
          updated_at: event.created_at,
        });
      }
    } catch (error) {
      logger.error("event poll failed", {
        source,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  };

  const suppressed = new Map<string, number>();
  const known = deps.knownWorkspaceEntries();
  const emitWorkspace = (kind: string, source: string) =>
    io.emit("workspace:changed", { kind, source, at: deps.now() });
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
  const security = createSecurity({ db, setting: deps.setting });
  // The previous HTTP layer parsed every request body as JSON regardless of Content-Type.
  app.use(express.json({ limit: "1mb", type: "*/*" }));
  app.use(workflowBodyError);
  app.use((req, _res, next) => {
    if (req.body === undefined) req.body = {};
    next();
  });
  app.use("/api", security.publicRouter);
  app.use("/api", security.protectedRouter);
  app.get("/api/health", (_req, res) => {
    res.set("Cache-Control", "no-store");
    try {
      db.prepare("SELECT id FROM tickets LIMIT 1").get();
      res.json({ status: "ready" });
    } catch {
      res.status(503).json({ status: "unavailable" });
    }
  });
  app.use(
    "/api",
    createApiRouter(deps, {
      db,
      notify: () => emitNewEvents("api"),
      notifyWorkspace,
    }),
  );
  configureHttp(app, dist);
  app.use(handleHttpError);
  const server = createServer(app);
  io = new SocketServer(server, {
    cors: {
      origin(origin, callback) {
        if (!origin || !security.config.lanEnabled || security.config.allowedOrigins.includes(origin))
          return callback(null, true);
        try {
          new URL(origin);
          callback(null, true);
        } catch {
          callback(new Error("origin is not allowed"), false);
        }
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
        if (originHost !== requestHost && !security.config.allowedOrigins.includes(origin))
          return next(new Error("origin is not allowed"));
      } catch {
        return next(new Error("origin is not allowed"));
      }
    }
    const session = security.auth.authenticateSocket(
      socket.handshake.headers as Record<string, string | string[] | undefined>,
    );
    if (!session) return next(new Error("authentication required"));
    next();
  });
  io.on("connection", (socket) => {
    socket.emit("tickets:ready", { connected: true });
    socket.on("runtime:watch", (enabled) => {
      if (enabled === true) socket.join("runtime-logs");
      else socket.leave("runtime-logs");
    });
  });

  const latestLog = db.prepare("SELECT max(id) AS id FROM runtime_logs");
  let observed = 0;
  const poll = setInterval(() => {
    emitNewEvents("sqlite");
    if (!io.sockets.adapter.rooms.has("runtime-logs")) return;
    try {
      const id = Number(latestLog.get()?.id);
      if (id !== observed) {
        observed = id;
        io.to("runtime-logs").emit("runtime:changed", id);
      }
    } catch {
      logger.error("runtime log poll failed");
    }
  }, 500);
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
    closeWatchers();
  });

  process.on("uncaughtException", (error) =>
    logger.error("uncaught exception", { error: error.stack || error.message }),
  );
  process.on("unhandledRejection", (reason) =>
    logger.error("unhandled rejection", {
      reason: reason instanceof Error ? reason.stack : String(reason),
    }),
  );
  server.on("error", (error) => {
    logger.error("cannot listen", { host, port, error: error.message });
    process.exit(1);
  });
  server.listen(port, host, () => {
    const address = server.address();
    console.log(`SDD Space running at http://${host}:${typeof address === "object" && address ? address.port : port}`);
    console.log(`SQLite database: ${databasePath}`);
  });
}
