import { Router } from "express";

export function createProviderRouter(registry: any) {
  const router = Router();
  router.get("/gateway/registry", (_req, res) => res.json(registry.list()));
  router.post("/gateway/providers", (req, res) =>
    res.status(201).json(registry.saveProvider(req.body)),
  );
  router.put("/gateway/providers/:id", (req, res) =>
    res.json(registry.saveProvider(req.body, req.params.id)),
  );
  router.delete("/gateway/providers/:id", (req, res) =>
    res.json(registry.deleteProvider(req.params.id)),
  );
  router.post("/gateway/providers/:id/health", async (req, res, next) => {
    try {
      res.json(await registry.health(req.params.id));
    } catch (error) {
      next(error);
    }
  });
  router.get(
    "/gateway/providers/:id/upstream-models",
    async (req, res, next) => {
      try {
        res.json(await registry.upstreamModels(req.params.id));
      } catch (error) {
        next(error);
      }
    },
  );
  router.post("/gateway/models", (req, res) =>
    res.status(201).json(registry.saveModel(req.body)),
  );
  router.put("/gateway/models/:id", (req, res) =>
    res.json(registry.saveModel(req.body, req.params.id)),
  );
  router.delete("/gateway/models/:id", (req, res) =>
    res.json(registry.deleteModel(req.params.id)),
  );
  router.post("/gateway/routes", (req, res) =>
    res.status(201).json(registry.saveRoute(req.body)),
  );
  router.put("/gateway/routes/:id", (req, res) =>
    res.json(registry.saveRoute(req.body, req.params.id)),
  );
  router.delete("/gateway/routes/:id", (req, res) =>
    res.json(registry.deleteRoute(req.params.id)),
  );
  router.get("/gateway/resolve/:name", (req, res) =>
    res.json(registry.resolve(req.params.name)),
  );
  return router;
}
