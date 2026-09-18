import { Router } from "express";

export function createRuntimeRouter(manager: any) {
  const router = Router();
  router.get("/gateway/runtimes", (_req, res) => res.json(manager.list()));
  router.get("/gateway/runtimes/active", (_req, res) =>
    res.json(manager.active()),
  );
  router.post("/gateway/sessions/:id/launch", async (req, res, next) => {
    try {
      res
        .status(201)
        .json(
          await manager.launch({
            sessionId: req.params.id,
            prompt: String(req.body.prompt || ""),
            model: req.body.model,
            resumeId: req.body.resumeId,
          }),
        );
    } catch (error) {
      next(error);
    }
  });
  router.post("/gateway/sessions/:id/runtime-input", (req, res) =>
    res.json(manager.input(req.params.id, String(req.body.input || ""))),
  );
  router.post(
    "/gateway/sessions/:id/runtime-cancel",
    async (req, res, next) => {
      try {
        res.json(await manager.cancel(req.params.id));
      } catch (error) {
        next(error);
      }
    },
  );
  return router;
}
