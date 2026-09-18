import { Router } from "express";
import {
  listWorkspaceFiles,
  saveWorkspaceAttachment,
} from "../workspace-files.ts";

export function createGatewayPersistenceRouter(service: any) {
  const router = Router();
  router.get("/gateway/conversations", (_req, res) =>
    res.json(service.conversations()),
  );
  router.post("/gateway/conversations", (req, res) =>
    res.status(201).json(service.createConversation(req.body)),
  );
  router.put("/gateway/conversations/:id", (req, res) =>
    res.json(service.updateConversation(req.params.id, req.body)),
  );
  router.get("/gateway/conversations/:id/history", (req, res) =>
    res.json(service.history(req.params.id, Number(req.query.after) || 0)),
  );
  router.post("/gateway/conversations/:id/messages", (req, res) =>
    res
      .status(201)
      .json(
        service.repository.appendMessage({
          ...req.body,
          conversationId: req.params.id,
        }),
      ),
  );
  router.post("/gateway/workspaces", (req, res) =>
    res.status(201).json(service.selectWorkspace(req.body)),
  );
  router.get("/gateway/workspaces/:id", (req, res) =>
    res.json(service.workspace(req.params.id)),
  );
  router.get("/gateway/workspaces/:id/files", (req, res, next) => {
    try {
      res.json(
        listWorkspaceFiles(
          service.workspace(req.params.id).root,
          String(req.query.q || ""),
          Number(req.query.limit) || 30,
        ),
      );
    } catch (error) {
      next(error);
    }
  });
  router.post("/gateway/workspaces/:id/attachments", (req, res, next) => {
    try {
      res
        .status(201)
        .json(
          saveWorkspaceAttachment(
            service.workspace(req.params.id).root,
            req.body || {},
          ),
        );
    } catch (error) {
      next(error);
    }
  });
  router.post("/gateway/runs", (req, res) =>
    res.status(201).json(service.startRun(req.body)),
  );
  router.get("/gateway/runs/:id", (req, res) =>
    res.json(service.run(req.params.id)),
  );
  router.get("/gateway/runs/:id/events", (req, res) =>
    res.json(
      service.events(
        req.params.id,
        Number(req.query.after) || 0,
        Number(req.query.limit) || 500,
      ),
    ),
  );
  router.post("/gateway/runs/:id/transition", (req, res) =>
    res.json(service.transitionRun(req.params.id, req.body.status)),
  );
  router.post("/gateway/runs/:id/cancel", (req, res) =>
    res.json(service.cancelRun(req.params.id)),
  );
  router.post("/gateway/runs/:id/retry", (req, res) =>
    res.status(201).json(service.retryRun(req.params.id, req.body)),
  );
  router.post("/gateway/runs/:id/events", (req, res) =>
    res
      .status(201)
      .json(
        service.appendEvent(req.params.id, req.body.type, req.body.payload),
      ),
  );
  router.post("/gateway/runs/:id/usage", (req, res) =>
    res.json(service.saveUsage(req.params.id, req.body)),
  );
  router.post("/gateway/runs/:id/tools", (req, res) =>
    res.json(service.saveTool({ ...req.body, runId: req.params.id })),
  );
  router.post("/gateway/sessions", (req, res) =>
    res.status(201).json(service.startSession(req.body)),
  );
  router.get("/gateway/sessions/:id", (req, res) =>
    res.json(service.session(req.params.id)),
  );
  router.post("/gateway/sessions/:id/transition", (req, res) =>
    res.json(
      service.transitionSession(req.params.id, req.body.status, req.body),
    ),
  );
  router.post("/gateway/sessions/:id/resume", (req, res) =>
    res.json(service.transitionSession(req.params.id, "starting", req.body)),
  );
  router.post("/gateway/sessions/:id/cancel", (req, res) => {
    const session = service.session(req.params.id);
    res.json(service.cancelRun(session.runId));
  });
  router.get("/gateway/inputs/waiting", (_req, res) =>
    res.json(service.waitingInputs()),
  );
  router.get("/gateway/sessions/:id/inputs", (req, res) =>
    res.json(service.pendingInputs(req.params.id)),
  );
  router.post("/gateway/sessions/:id/inputs", (req, res) =>
    res.status(201).json(service.requestInput(req.params.id, req.body)),
  );
  router.post(
    "/gateway/sessions/:id/inputs/:requestId",
    async (req, res, next) => {
      try {
        res.json(
          await service.answerInput(
            req.params.id,
            req.params.requestId,
            req.body.response ?? "",
          ),
        );
      } catch (error) {
        next(error);
      }
    },
  );
  return router;
}
