import { existsSync } from "node:fs";
import { join } from "node:path";
import express, { type ErrorRequestHandler, type Express } from "express";
import { redactSensitiveValue } from "./gateway/security.ts";
import { logger } from "./logging.ts";

const SPA_ROUTES = [
  "/",
  "/index.html",
  "/activity",
  "/agent",
  // Working one ticket with another workspace, which is its own window rather than part of the agent drawer.
  "/cowork",
  "/operations",
  "/instructions",
  "/workflows",
  "/skills",
  "/settings",
  // Where an invite link lands, which is the one route reached without a session.
  "/join",
];

export function configureHttp(app: Express, dist: string) {
  app.use(express.static(dist, { index: false, fallthrough: true }));

  const serveApp: express.RequestHandler = (_req, res) => {
    const indexPath = join(dist, "index.html");
    if (!existsSync(indexPath)) {
      res
        .status(503)
        .type("text/plain")
        .send(
          "React UI is not built. Run `pnpm install && pnpm vk:build` from the workspace root.",
        );
      return;
    }
    res.sendFile(indexPath);
  };

  app.get(SPA_ROUTES, serveApp);
  app.get(/^\/(?:workflows|skills)\/[a-z0-9-]+$/, serveApp);
  app.get(/^\/tickets\/\d+$/, serveApp);
  app.use((_req, res) => res.status(404).type("text/plain").send("not found"));
}

export const handleHttpError: ErrorRequestHandler = (
  error,
  req,
  res,
  _next,
) => {
  const message = String(
    redactSensitiveValue(
      error instanceof Error ? error.message : String(error),
    ),
  );
  logger.error("request failed", {
    method: req.method,
    path: req.path,
    message,
  });
  if (res.headersSent) {
    res.end();
    return;
  }
  if (req.path.startsWith("/api/")) {
    res.status(400).json({ error: message });
    return;
  }
  res.status(500).json({ error: message });
};
