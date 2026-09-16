import { createServer } from "node:http";
import { join, resolve } from "node:path";
import express from "express";
import { Server as SocketServer } from "socket.io";
import { createApiRouter } from "./api.ts";
import { configureHttp, handleHttpError } from "./http.ts";
import { watchWorkspaceFiles } from "./watchers.ts";

export function startServer(args: Record<string, any>, deps: Record<string, any>) {
  const host = args.host || "127.0.0.1";
  const port = Number(args.port || 8765);
  const db = deps.openDb();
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
      console.error(`[vibe-kanban] event poll failed (${source}): ${error instanceof Error ? error.message : String(error)}`);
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
  app.use("/api", createApiRouter(deps, { db, notify: () => emitNewEvents("api"), notifyWorkspace }));
  configureHttp(app, dist);
  app.use(handleHttpError);
  const server = createServer(app);
  io = new SocketServer(server, { cors: { origin: "*" } });
  io.on("connection", (socket) => socket.emit("tickets:ready", { connected: true }));

  const poll = setInterval(() => emitNewEvents("sqlite"), 500);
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

  process.on("uncaughtException", (error) => console.error(`[vibe-kanban] uncaught exception: ${error.stack || error.message}`));
  process.on("unhandledRejection", (reason) => console.error(`[vibe-kanban] unhandled rejection: ${reason instanceof Error ? reason.stack : String(reason)}`));
  server.on("error", (error) => {
    console.error(`[vibe-kanban] cannot listen on ${host}:${port}: ${error.message}`);
    process.exit(1);
  });
  server.listen(port, host, () => {
    const address = server.address();
    console.log(`Vibe Kanban running at http://${host}:${typeof address === "object" && address ? address.port : port}`);
    console.log(`SQLite database: ${databasePath}`);
  });
}
