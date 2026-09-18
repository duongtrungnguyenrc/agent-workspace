import { Router } from "express";

export function createDispatchRouter(service: any) {
  const router = Router();
  router.post("/tickets/:id/dispatch", async (req, res, next) => {
    try {
      res
        .status(201)
        .json(await service.dispatch(Number(req.params.id), req.body));
    } catch (error) {
      next(error);
    }
  });
  router.get("/tickets/:id/executions", (req, res, next) => {
    try {
      res.json(service.executions(Number(req.params.id)));
    } catch (error) {
      next(error);
    }
  });
  for (const action of ["cancel", "retry", "resume", "input"] as const) {
    router.post(`/gateway/executions/:id/${action}`, async (req, res, next) => {
      try {
        if (action === "cancel") res.json(await service.cancel(req.params.id));
        else if (action === "retry")
          res
            .status(201)
            .json(await service.retry(req.params.id, req.body.idempotencyKey));
        else if (action === "resume")
          res.json(await service.resume(req.params.id));
        else
          res.json(
            await service.input(
              req.params.id,
              String(req.body.input || ""),
              req.body.requestId,
            ),
          );
      } catch (error) {
        next(error);
      }
    });
  }
  return router;
}
