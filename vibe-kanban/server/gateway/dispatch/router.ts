import { Router } from "express";

export function createDispatchRouter(
  service: any,
  scopeFor?: (res: any) => Set<number> | null,
) {
  const router = Router();
  /** Someone invited to one ticket cannot set an agent on another, however they ask. */
  const outOfScope = (res: any, ticketId: number) => {
    const scope = scopeFor?.(res);
    if (!scope || scope.has(Number(ticketId))) return false;
    res.status(404).json({ error: "not found" });
    return true;
  };
  router.post("/tickets/:id/dispatch", async (req, res, next) => {
    try {
      if (outOfScope(res, Number(req.params.id))) return;
      res
        .status(201)
        .json(await service.dispatch(Number(req.params.id), req.body));
    } catch (error) {
      next(error);
    }
  });
  router.get("/tickets/:id/executions", (req, res, next) => {
    try {
      if (outOfScope(res, Number(req.params.id))) return;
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
              res.locals.gatewaySession?.member || null,
            ),
          );
      } catch (error) {
        next(error);
      }
    });
  }
  /**
   * Turn-taking. Held by heartbeating, so a closed tab releases the session on its own rather than locking it until
   * somebody notices. An owner may take a session outright; anyone else is told who has it.
   */
  router.get("/gateway/sessions/:id/control", (req, res, next) => {
    try {
      res.json({
        holder: service.claims?.holder(req.params.id) || null,
        last: service.claims?.current(req.params.id) || null,
        idleMs: service.claims?.idleMs ?? null,
      });
    } catch (error) {
      next(error);
    }
  });
  for (const action of ["claim", "heartbeat", "release"] as const) {
    router.post(`/gateway/sessions/:id/${action}`, (req, res, next) => {
      try {
        const member = res.locals.gatewaySession?.member || null;
        if (!service.claims || !member)
          return res.json({ ok: true, holder: null });
        if (action === "heartbeat")
          return res.json({
            ok: true,
            holder: service.claims.heartbeat(req.params.id, member.id),
          });
        if (action === "release")
          return res.json({
            ...service.claims.release(req.params.id, member.id),
            holder: null,
          });
        const result = service.claims.claim(req.params.id, member, {
          force: Boolean(req.body?.force),
        });
        if (!result.ok)
          return res
            .status(409)
            .json({ error: result.reason, holder: result.holder });
        res.json({
          ok: true,
          holder: result.claim,
          takenFrom: result.takenFrom,
        });
      } catch (error) {
        next(error);
      }
    });
  }

  return router;
}
