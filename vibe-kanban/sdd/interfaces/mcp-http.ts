import { once } from "node:events";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import express, { type ErrorRequestHandler } from "express";

export async function serveWorkflowMcpHttp(
  port: number,
  createServer: () => McpServer,
  authenticate: (token: string) => boolean,
  closeDatabase: () => void,
) {
  const app = express();
  app.disable("x-powered-by");
  app.use("/mcp", (req, res, next) => {
    const endpoint = new URL(`http://127.0.0.1:${req.socket.localPort}`);
    const origin = req.headers.origin;
    res.set("Cache-Control", "no-store");
    if (
      req.socket.remoteAddress !== "127.0.0.1" ||
      req.headers.host !== endpoint.host ||
      (origin !== undefined && origin !== endpoint.origin)
    ) {
      res.status(403).json({ error: "MCP loopback origin required" });
      return;
    }
    const match = req.headers.authorization?.match(
      /^Bearer ([A-Za-z0-9_-]{43})$/,
    );
    if (!match || !authenticate(match[1])) {
      res.set("WWW-Authenticate", "Bearer");
      res.status(401).json({ error: "MCP credential is missing or invalid" });
      return;
    }
    next();
  });
  app.post(
    "/mcp",
    express.json({ limit: "128kb", inflate: false }),
    async (req, res) => {
      if (!req.is("application/json")) {
        res.status(415).json({ error: "MCP requires JSON requests" });
        return;
      }
      const mcp = createServer();
      const transport = new StreamableHTTPServerTransport({
        sessionIdGenerator: undefined,
        enableJsonResponse: true,
      });
      try {
        await mcp.connect(transport);
        await transport.handleRequest(req, res, req.body);
      } finally {
        await mcp.close();
      }
    },
  );
  app.all("/mcp", (_req, res) => {
    res.set("Allow", "POST");
    res.status(405).end();
  });
  const onError: ErrorRequestHandler = (error, _req, res, _next) => {
    if (res.headersSent) {
      res.destroy();
      return;
    }
    const status = [400, 413, 415].includes(error?.status) ? error.status : 500;
    res.status(status).json({ error: "MCP request failed" });
  };
  app.use(onError);

  const listener = app.listen(port, "127.0.0.1");
  await once(listener, "listening");
  listener.requestTimeout = 15_000;
  listener.headersTimeout = 10_000;
  const address = listener.address();
  if (!address || typeof address === "string")
    throw new Error("Missing MCP address");
  const stop = () => {
    listener.close();
    listener.closeIdleConnections();
  };
  process.once("SIGTERM", stop);
  process.once("SIGINT", stop);
  listener.once("close", () => {
    process.removeListener("SIGTERM", stop);
    process.removeListener("SIGINT", stop);
    closeDatabase();
  });
  console.error(`SDD MCP listening at http://127.0.0.1:${address.port}/mcp`);
}
