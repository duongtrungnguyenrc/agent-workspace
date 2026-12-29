import { createWorkflowRunRouter } from "./workflow-runs.ts";
import { runtimeLogDetail, runtimeLogPage } from "../sdd/persistence/runtime-logs.ts";
import { collectFeatureKnowledge } from "../tickets/application/context/feature-knowledge.ts";
import { Router, type Request, type Response } from "express";
import { validateWorkflow } from "../sdd/application/validate-workflow.ts";
import { workflowValidationPath } from "../sdd/interfaces/workflow-validation.ts";

type Dependencies = Record<string, any>;
type ApiContext = {
  db: any;
  notify: () => void;
  notifyWorkspace: (kind: string, name?: string) => void;
};

function methodNotAllowed(_req: Request, res: Response) {
  res.status(405).json({ error: "method not allowed" });
}

export function createApiRouter(deps: Dependencies, context: ApiContext) {
  const {
    STATUSES,
    TICKET_TYPES,
    KINDS,
    agentReloadReminder,
    workspaceDrift,
    setSetting,
    latestRevision,
    listInstructions,
    saveInstruction,
    listSkills,
    listMarketplaces,
    addMarketplace,
    removeMarketplace,
    browseMarketplace,
    installMarketplaceSkill,
    updateMarketplaceSkill,
    createSkill,
    recordWorkspaceRevision,
    getSkill,
    saveSkillFile,
    deleteSkillFile,
    linkSkill,
    setSkillWorkflow,
    deleteSkill,
    listWorkflows,
    createWorkflow,
    loadWorkflow,
    saveWorkflow,
    setDefaultWorkflow,
    deleteWorkflow,
    listTickets,
    branchHistory,
    ticketBrief,
    ticketBranchHistory,
    linkRevision,
    listActivity,
    smartSearch,
    createTicket,
    ticketWithGuidance,
    deleteTicket,
    approve,
    start,
    transition,
    commentTicket,
    requestPlanChanges,
    setOpenQuestions,
    localReview,
    updateTicket,
    updateProgress,
    progressLog,
    moveTicket,
    updatePr,
    updatePipeline,
    actionLog,
    reloadWorkspace,
  } = deps;
  const { db, notify, notifyWorkspace } = context;
  const options = context;
  const router = Router();
  router.use(createWorkflowRunRouter(db, notify, deps.decideDeliveryGate));
  router.get("/runtime/logs", (req, res) => {
    res.set("Cache-Control", "no-store");
    const after = req.query.after ?? "0";
    if (typeof after !== "string" || !/^\d+$/.test(after) || !Number.isSafeInteger(Number(after)))
      return res.status(400).json({ error: "Invalid runtime cursor" });
    res.json(runtimeLogPage(db, Number(after)));
  });
  router.get("/runtime/logs/:eventId", (req, res) => {
    res.set("Cache-Control", "no-store");
    const id = Number(req.params.eventId);
    if (!/^[1-9]\d*$/.test(req.params.eventId) || !Number.isSafeInteger(id))
      return res.status(400).json({ error: "Invalid runtime event ID" });
    const detail = runtimeLogDetail(db, id);
    if (!detail) return res.status(404).json({ error: "Runtime event no longer available" });
    res.json(detail);
  });
  router.post(workflowValidationPath, (req, res) => {
    const result = validateWorkflow(req.body);
    res.status(result.valid ? 200 : 400).json(result);
  });
  router.all(workflowValidationPath, methodNotAllowed);
  router.param("name", (req, res, next, value) => {
    if (!/^[a-z0-9-]+$/.test(value)) return res.status(404).json({ error: "not found" });
    next();
  });
  router.param("id", (req, res, next, value) => {
    if (!/^\d+$/.test(value)) return res.status(404).json({ error: "not found" });
    next();
  });

  router.get("/workspace", (_req, res) => res.json({ reminder: agentReloadReminder(db), drift: workspaceDrift(db) }));
  router.all("/workspace", methodNotAllowed);
  router.post("/workspace/ack", (_req, res) => {
    setSetting(db, "agent_reload_ack", latestRevision(db));
    res.json({ reminder: agentReloadReminder(db) });
  });
  router.all("/workspace/ack", methodNotAllowed);

  router.get("/instructions", (_req, res) => res.json(listInstructions()));
  router.all("/instructions", methodNotAllowed);
  router.post("/instructions/:name", (req, res) => {
    if (!new Set(["agents", "projects"]).has(req.params.name)) return res.status(404).json({ error: "not found" });
    const result = saveInstruction(req.params.name, req.body);
    notifyWorkspace("instructions", req.params.name);
    res.json(result);
  });
  router.all("/instructions/:name", (req, res) => {
    if (!new Set(["agents", "projects"]).has(req.params.name)) return res.status(404).json({ error: "not found" });
    methodNotAllowed(req, res);
  });

  router.get("/skills", (req, res) => res.json(listSkills(req.query)));

  // Skills other people wrote. Fetching and installing both touch the network and the workspace, so both are explicit.
  router.get("/marketplace", (_req, res) => res.json(listMarketplaces(db)));
  router.post("/marketplace/sources", (req, res) => res.status(201).json(addMarketplace(db, req.body)));
  router.delete("/marketplace/sources/:id", (req, res) => res.json(removeMarketplace(db, { id: req.params.id })));
  router.post("/marketplace/browse", (req, res) => res.json(browseMarketplace(db, req.body || {})));
  router.post("/marketplace/install", (req, res) => {
    const result = installMarketplaceSkill(db, req.body || {});
    notifyWorkspace("skills", result.installed);
    res.status(201).json(result);
  });
  router.post("/marketplace/update", (req, res) => {
    const result = updateMarketplaceSkill(db, req.body || {});
    notifyWorkspace("skills", result.installed);
    res.json(result);
  });
  router.post("/skills", (req, res) => {
    const result = createSkill(req.body);
    recordWorkspaceRevision(db, "skill", result.name, "created", result.description);
    notifyWorkspace("skills", result.name);
    res.status(201).json(result);
  });
  router.all("/skills", methodNotAllowed);
  router.get("/skills/:name", (req, res) => res.json(getSkill(req.params.name)));
  router.post("/skills/:name/:action", (req, res) => {
    const { name, action } = req.params;
    const body = req.body;
    let result;
    let change: [string, string] | null = null;
    if (action === "save") {
      result = saveSkillFile(name, body.path, body.content);
      change = ["updated", `edited ${body.path || "SKILL.md"}`];
    } else if (action === "delete-file") {
      result = deleteSkillFile(name, body.path);
      change = ["updated", `removed ${body.path}`];
    } else if (action === "link") {
      result = linkSkill(name, { claude: body.claude, codex: body.codex });
    } else if (action === "workflow") {
      result = setSkillWorkflow(name, body.workflow);
      change = ["updated", result.workflow ? `now runs the ${result.workflow} workflow` : "no longer names a workflow"];
    } else if (action === "delete") {
      result = deleteSkill(name, body);
      change = ["deleted", ""];
    } else return res.status(404).json({ error: "unknown action" });
    if (change) recordWorkspaceRevision(db, "skill", name, change[0], change[1]);
    notifyWorkspace("skills", name);
    res.json(result);
  });
  router.post("/skills/:name", (_req, res) => res.status(404).json({ error: "unknown action" }));
  router.all("/skills/:name", methodNotAllowed);
  router.all("/skills/:name/:action", methodNotAllowed);

  router.get("/workflows", (_req, res) => res.json({ ...listWorkflows(), drift: workspaceDrift(db) }));
  router.post("/workflows", (req, res) => {
    const created = createWorkflow(req.body);
    recordWorkspaceRevision(db, "workflow", created.name, "created", created.description);
    notifyWorkspace("workflow", created.name);
    res.status(201).json(created);
  });
  router.all("/workflows", methodNotAllowed);
  router.get("/workflows/:name", (req, res) => res.json(loadWorkflow(req.params.name)));
  router.post("/workflows/:name", (req, res) => {
    const result = saveWorkflow({ ...req.body, name: req.params.name }, req.params.name);
    recordWorkspaceRevision(db, "workflow", req.params.name, "updated", "stages or settings changed");
    notifyWorkspace("workflow", req.params.name);
    res.json({ ...result, drift: workspaceDrift(db) });
  });
  router.post("/workflows/:name/:action", (req, res) => {
    const { name, action } = req.params;
    let result;
    let change;
    if (action === "default") {
      result = setDefaultWorkflow(name);
      change = "default";
    } else if (action === "delete") {
      result = deleteWorkflow(name);
      change = "deleted";
    } else return res.status(404).json({ error: "unknown action" });
    recordWorkspaceRevision(db, "workflow", name, change, "");
    notifyWorkspace("workflow", name);
    res.json(change === "deleted" ? result : { ...result, drift: workspaceDrift(db) });
  });
  router.all("/workflows/:name", methodNotAllowed);
  router.all("/workflows/:name/:action", methodNotAllowed);

  router.get("/tickets", (_req, res) =>
    res.json({
      statuses: STATUSES,
      types: TICKET_TYPES,
      kinds: KINDS,
      tickets: listTickets(db),
    }),
  );
  router.post("/tickets", (req, res) => {
    const result = createTicket(db, {
      ...req.body,
      actor: req.body.actor || "user",
    });
    notify();
    res.status(201).json(result);
  });
  router.all("/tickets", methodNotAllowed);
  router.get("/activity", (req, res) =>
    res.json(listActivity(db, { limit: req.query.limit, before: req.query.before })),
  );
  router.all("/activity", methodNotAllowed);
  router.get("/search", (req, res) => {
    const query = typeof req.query.q === "string" ? req.query.q : "";
    res.json(
      smartSearch(db, {
        _: ["smart-search", query],
        type: req.query.type,
        kind: req.query.kind,
        status: req.query.status,
        parent_for: req.query.parent_for,
        limit: req.query.limit,
      }),
    );
  });
  router.all("/search", methodNotAllowed);

  router.get("/tickets/history", (req, res) =>
    res.json(branchHistory(db, { ids: typeof req.query.ids === "string" ? req.query.ids : "" })),
  );
  router.all("/tickets/history", methodNotAllowed);

  router.get("/tickets/:id/brief", (req, res) =>
    res.json(
      ticketBrief(db, Number(req.params.id), {
        max_bytes: req.query.max_bytes !== undefined ? Number(req.query.max_bytes) : undefined,
        view: req.query.view,
        include_siblings: req.query.include_siblings !== "false",
      }),
    ),
  );
  router.all("/tickets/:id/brief", methodNotAllowed);

  router.post("/tickets/:id/revision-links", (req, res) => {
    const result = linkRevision(db, Number(req.params.id), { ...req.body, actor: "user" });
    notify();
    res.status(201).json(result);
  });
  router.all("/tickets/:id/revision-links", methodNotAllowed);

  router.get("/tickets/:id/knowledge-search", (req, res) =>
    res.json(
      deps.ticketKnowledgeSearch(db, Number(req.params.id), {
        query: req.query.q || req.query.query || "",
        view: req.query.view,
        cursor: req.query.cursor,
        limit: req.query.limit ? Number(req.query.limit) : undefined,
        max_bytes: req.query.max_bytes ? Number(req.query.max_bytes) : undefined,
      }),
    ),
  );
  router.all("/tickets/:id/knowledge-search", methodNotAllowed);

  router.get("/tickets/:id/graph", (req, res) => {
    res.json(collectFeatureKnowledge(context.db, deps.ticketWithGuidance(context.db, Number(req.params.id))));
  });
  router.all("/tickets/:id/graph", methodNotAllowed);

  router.get("/tickets/:id", (req, res) => res.json(ticketWithGuidance(db, Number(req.params.id))));
  router.delete("/tickets/:id", (req, res) => {
    const result = deleteTicket(db, Number(req.params.id), {
      cascade: req.query.cascade === "true",
      actor: "user",
    });
    notify();
    res.json(result);
  });
  router.post("/tickets/:id/:action", (req, res) => {
    const id = Number(req.params.id);
    const { action } = req.params;
    const body = req.body;
    let result;
    if (action === "delete") result = deleteTicket(db, id, { ...body, actor: body.actor || "user" });
    else if (action === "approve") result = approve(db, id, body.actor || "user", body);
    else if (action === "start") result = start(db, id, body);
    else if (action === "hold") result = transition(db, id, "hold", "ticket.status_changed", body);
    else if (action === "comment") result = commentTicket(db, id, body);
    else if (action === "plan-changes") result = requestPlanChanges(db, id, { ...body, actor: body.actor || "user" });
    else if (action === "questions") result = setOpenQuestions(db, id, body);
    else if (action === "local-review") result = localReview(db, id, body);
    else if (action === "review") result = transition(db, id, "in_review", "ticket.review_requested", body);
    else if (action === "close") result = transition(db, id, "closed", "ticket.closed", body);
    else if (action === "cancel") result = transition(db, id, "cancelled", "ticket.status_changed", body);
    else if (action === "update") result = updateTicket(db, id, { ...body, actor: body.actor || "user" });
    else if (action === "progress") result = updateProgress(db, id, body);
    else if (action === "progress-log") result = progressLog(db, id, body);
    else if (action === "move") result = moveTicket(db, id, body.status, body);
    else if (action === "pr") result = updatePr(db, id, body);
    else if (action === "pipeline") result = updatePipeline(db, id, body);
    else if (action === "action-log") result = actionLog(db, id, body);
    else if (action === "reload")
      result = reloadWorkspace(db, id, {
        ...body,
        actor: body.actor || "user",
      });
    else return res.status(404).json({ error: "unknown action" });
    notify();
    res.json(result);
  });
  router.post("/tickets/:id", (_req, res) => res.status(404).json({ error: "unknown action" }));
  router.all("/tickets/:id", methodNotAllowed);
  router.all("/tickets/:id/:action", methodNotAllowed);
  router.use((_req, res) => res.status(404).json({ error: "not found" }));

  return router;
}
