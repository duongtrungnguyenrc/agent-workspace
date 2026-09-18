import { Router } from "express";
export function createOperationsRouter(service: any) {
  const router = Router();
  router.get("/gateway/operations/summary", (_req, res) =>
    res.json(service.summary()),
  );
  router.get("/gateway/limits", (_req, res) => res.json(service.listLimits()));
  router.post("/gateway/limits", (req, res) =>
    res.status(201).json(service.saveLimit(req.body)),
  );
  router.put("/gateway/limits/:id", (req, res) =>
    res.json(service.saveLimit(req.body, req.params.id)),
  );
  router.delete("/gateway/limits/:id", (req, res) =>
    res.json(service.removeLimit(req.params.id)),
  );
  router.post("/gateway/operations/runs/:id/cancel", (req, res) =>
    res.json(service.cancelRun(req.params.id)),
  );
  router.post("/gateway/operations/retention/preview", (req, res) =>
    res.json(service.retentionPreview(Number(req.body.days) || 30)),
  );
  router.post("/gateway/operations/retention/apply", (req, res) =>
    res.json(service.applyRetention(Number(req.body.days) || 30)),
  );
  return router;
}
