import { Router } from "express";
export function createRoutingRouter(service: any) {
  const router = Router();
  router.get("/gateway/policies", (_req, res) => res.json(service.list()));
  router.post("/gateway/policies", (req, res) =>
    res.status(201).json(service.save(req.body)),
  );
  router.put("/gateway/policies/:id", (req, res) =>
    res.json(service.save(req.body, req.params.id)),
  );
  router.delete("/gateway/policies/:id", (req, res) =>
    res.json(service.remove(req.params.id)),
  );
  router.post("/gateway/routing/preview", (req, res) =>
    res.json(service.preview(req.body)),
  );
  router.get("/gateway/routing/decisions", (req, res) =>
    res.json(
      service.history(
        req.query.policyId ? String(req.query.policyId) : undefined,
      ),
    ),
  );
  return router;
}
