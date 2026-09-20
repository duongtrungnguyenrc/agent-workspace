import { Router } from "express";

export function createRuntimeRouter(manager: any, claims?: any) {
  const router = Router();
  /**
   * The agent panel talks to a session directly, so turn-taking has to hold here too — enforcing it only on the
   * dispatch path would leave the obvious way in wide open.
   */
  const maySteer = (sessionId: string, member: any) => {
    if (!claims || !member) return null;
    const allowed = claims.maySteer(sessionId, member);
    return allowed.ok ? null : allowed;
  };
  router.get("/gateway/runtimes", (_req, res) => res.json(manager.list()));
  router.get("/gateway/runtimes/active", (_req, res) =>
    res.json(manager.active()),
  );
  router.post("/gateway/sessions/:id/launch", async (req, res, next) => {
    try {
      res.status(201).json(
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
  router.post("/gateway/sessions/:id/runtime-input", (req, res) => {
    const refused = maySteer(req.params.id, res.locals.gatewaySession?.member);
    if (refused)
      return res
        .status(409)
        .json({ error: refused.reason, holder: refused.holder || null });
    res.json(manager.input(req.params.id, String(req.body.input || "")));
  });
  router.post(
    "/gateway/sessions/:id/runtime-cancel",
    async (req, res, next) => {
      try {
        const refused = maySteer(
          req.params.id,
          res.locals.gatewaySession?.member,
        );
        if (refused)
          return res
            .status(409)
            .json({ error: refused.reason, holder: refused.holder || null });
        res.json(await manager.cancel(req.params.id));
      } catch (error) {
        next(error);
      }
    },
  );
  return router;
}
