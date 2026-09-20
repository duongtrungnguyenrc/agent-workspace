import { Router, type Request, type Response } from "express";

type Dependencies = Record<string, any>;
type ApiContext = {
  db: any;
  notify: () => void;
  notifyWorkspace: (kind: string, name?: string) => void;
  /** Lets the server tell the agent working on a ticket what a person just did. */
  onInteraction?: (
    ticketId: number,
    interaction: { kind: string; status?: string; note: string },
  ) => void;
  /** Tells one person's open tabs that something is now waiting on them. */
  onMention?: (memberId: string, mention: unknown) => void;
  /** Asks another workspace to take part of a ticket, with a link that opens only that ticket. */
  inviteToCowork?: (
    ticketId: number,
    input: {
      peerUrl: string;
      peerName?: string;
      peerCode?: string;
      part: string;
    },
  ) => Promise<unknown>;
  /** A co-work code for a ticket, minted for nobody in particular. */
  coworkCode?: (ticketId: number) => { joinCode: string };
  /** An agent's proposal for which half of the work is whose, written into the shared plan. */
  divideCowork?: (
    ticketId: number,
  ) => Promise<{ parts: unknown[]; reason: string }>;
};

/**
 * Who did this. A person who joined through an invite is named by their session and cannot be renamed by the
 * request body: signing someone else's name to an approval was possible until members existed, because `actor` was
 * whatever the client sent. The owner keeps the body-supplied value, which is how the CLI — the agent — says which
 * role it is acting as on its own machine.
 */
function actorFor(res: Response, supplied?: unknown, fallback = "user") {
  const session = res.locals.gatewaySession;
  const member = session?.member;
  if (member && session?.role !== "owner") return String(member.displayName);
  return String(supplied || "").trim() || member?.displayName || fallback;
}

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
    ticketScope,
    memberTicketScope,
    listCowork,
    coworkForTicket,
    createInvite,
    findMentions,
    recordMention,
    listMentions,
    resolveMention,
    readMentions,
    handoffTicket,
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
    listActivity,
    smartSearch,
    createTicket,
    ticketWithGuidance,
    deleteTicket,
    approve,
    start,
    transition,
    commentTicket,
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

  /**
   * Which tickets the person making this request may see. Null means all of them, which is every owner and every
   * member invited to the workspace rather than to one piece of it.
   *
   * Access to a feature has to mean access to its tasks — handing someone a feature and none of the work under it
   * would be handing them nothing they can open — so a scope is a ticket and everything beneath it.
   */
  function scopeFor(res: Response): Set<number> | null {
    const member = res.locals.gatewaySession?.member;
    if (!member || !memberTicketScope) return null;
    return memberTicketScope(db, member);
  }

  /** Out of scope reads as missing rather than forbidden: whether it exists is not theirs to learn. */
  function outOfScope(res: Response, ticketId: number) {
    const scope = scopeFor(res);
    if (!scope || scope.has(Number(ticketId))) return false;
    res.status(404).json({ error: "not found" });
    return true;
  }

  /**
   * An @name in something a person wrote becomes something waiting on that person. Only when the workspace has
   * members: a solo workspace writing "@ me" to itself is noise, not a notification.
   */
  function notifyMentions(
    res: Response,
    ticketId: number,
    text: string,
    actor: string,
  ) {
    if (!findMentions) return;
    const self = res.locals.gatewaySession?.member?.id;
    for (const member of findMentions(db, text)) {
      if (member.id === self) continue;
      const mention = recordMention(db, {
        memberId: member.id,
        kind: "mention",
        subjectType: "ticket",
        subjectId: String(ticketId),
        text: text.trim().slice(0, 500),
        createdBy: actor,
      });
      context.onMention?.(member.id, mention);
    }
  }

  /**
   * Co-working a ticket: who has been asked to take part of it, and asking somebody new.
   *
   * What travels is an invite scoped to this ticket and the work under it — never the workspace. The other side
   * opens it on their own machine and their own agent does that part.
   */
  router.get("/tickets/:id/cowork", (req, res) => {
    const id = Number(req.params.id);
    if (outOfScope(res, id)) return;
    res.json(coworkForTicket(db, id));
  });
  /**
   * A code to hand over by other means — read out, sent in a message — rather than to a workspace on this network.
   *
   * It is the same thing the Invite button sends, minus the sending: a secret good for this ticket's co-work
   * endpoints and nothing else. There is no address in it and no page to open, because co-work is not somewhere
   * you go; whoever takes it up does so in their own workspace.
   */
  router.post("/tickets/:id/cowork/code", (req, res, next) => {
    try {
      const id = Number(req.params.id);
      if (outOfScope(res, id)) return;
      if (!context.coworkCode)
        return res
          .status(503)
          .json({ error: "co-work is not available in this build" });
      res.status(201).json(context.coworkCode(id));
    } catch (error) {
      next(error);
    }
  });
  /**
   * Asking an agent how this ticket should be split between the workspaces on it.
   *
   * The elector decides the shape of the work inside one workspace; this decides which half is whose across two.
   * What comes back is written into the shared plan and said in the conversation, so both sides see the division
   * and the reason for it — and either can change or drop a part. A proposal, not an instruction.
   */
  router.post("/tickets/:id/cowork/divide", async (req, res, next) => {
    try {
      const id = Number(req.params.id);
      if (outOfScope(res, id)) return;
      if (!context.divideCowork)
        return res
          .status(503)
          .json({ error: "co-work is not available in this build" });
      res.json(await context.divideCowork(id));
    } catch (error) {
      next(error);
    }
  });
  router.post("/tickets/:id/cowork/invite", async (req, res, next) => {
    try {
      const id = Number(req.params.id);
      if (outOfScope(res, id)) return;
      if (!context.inviteToCowork)
        return res
          .status(503)
          .json({ error: "co-work is not available in this build" });
      res
        .status(201)
        .json(
          await context.inviteToCowork(id, {
            peerUrl: String(req.body?.peerUrl || ""),
            peerName: String(req.body?.peerName || ""),
            peerCode: String(req.body?.peerCode || ""),
            part: String(req.body?.part || ""),
          }),
        );
    } catch (error) {
      next(error);
    }
  });

  router.get("/mentions", (_req, res) => {
    const member = (res.locals.gatewaySession as any)?.member;
    if (!member) return res.json([]);
    res.json(listMentions(db, { memberId: member.id }));
  });
  router.post("/mentions/read", (_req, res) => {
    const member = (res.locals.gatewaySession as any)?.member;
    if (!member) return res.json({ read: 0 });
    res.json(readMentions(db, { memberId: member.id }));
  });
  router.post("/mentions/:mentionId/resolve", (req, res) => {
    const member = (res.locals.gatewaySession as any)?.member;
    res.json(
      resolveMention(db, {
        id: String(req.params.mentionId),
        memberId: member?.id,
      }),
    );
  });

  router.param("name", (req, res, next, value) => {
    if (!/^[a-z0-9-]+$/.test(value))
      return res.status(404).json({ error: "not found" });
    next();
  });
  router.param("id", (req, res, next, value) => {
    if (!/^\d+$/.test(value))
      return res.status(404).json({ error: "not found" });
    next();
  });

  router.get("/workspace", (_req, res) =>
    res.json({ reminder: agentReloadReminder(db), drift: workspaceDrift(db) }),
  );
  router.all("/workspace", methodNotAllowed);
  router.post("/workspace/ack", (_req, res) => {
    setSetting(db, "agent_reload_ack", latestRevision(db));
    res.json({ reminder: agentReloadReminder(db) });
  });
  router.all("/workspace/ack", methodNotAllowed);

  router.get("/instructions", (_req, res) => res.json(listInstructions()));
  router.all("/instructions", methodNotAllowed);
  router.post("/instructions/:name", (req, res) => {
    if (!new Set(["agents", "projects"]).has(req.params.name))
      return res.status(404).json({ error: "not found" });
    const result = saveInstruction(req.params.name, req.body);
    notifyWorkspace("instructions", req.params.name);
    res.json(result);
  });
  router.all("/instructions/:name", (req, res) => {
    if (!new Set(["agents", "projects"]).has(req.params.name))
      return res.status(404).json({ error: "not found" });
    methodNotAllowed(req, res);
  });

  router.get("/skills", (_req, res) => res.json(listSkills()));

  // Skills other people wrote. Fetching and installing both touch the network and the workspace, so both are explicit.
  router.get("/marketplace", (_req, res) => res.json(listMarketplaces(db)));
  router.post("/marketplace/sources", (req, res) =>
    res.status(201).json(addMarketplace(db, req.body)),
  );
  router.delete("/marketplace/sources/:id", (req, res) =>
    res.json(removeMarketplace(db, { id: req.params.id })),
  );
  router.post("/marketplace/browse", (req, res) =>
    res.json(browseMarketplace(db, req.body || {})),
  );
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
    recordWorkspaceRevision(
      db,
      "skill",
      result.name,
      "created",
      result.description,
    );
    notifyWorkspace("skills", result.name);
    res.status(201).json(result);
  });
  router.all("/skills", methodNotAllowed);
  router.get("/skills/:name", (req, res) =>
    res.json(getSkill(req.params.name)),
  );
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
      change = [
        "updated",
        result.workflow
          ? `now runs the ${result.workflow} workflow`
          : "no longer names a workflow",
      ];
    } else if (action === "delete") {
      result = deleteSkill(name, body);
      change = ["deleted", ""];
    } else return res.status(404).json({ error: "unknown action" });
    if (change)
      recordWorkspaceRevision(db, "skill", name, change[0], change[1]);
    notifyWorkspace("skills", name);
    res.json(result);
  });
  router.post("/skills/:name", (_req, res) =>
    res.status(404).json({ error: "unknown action" }),
  );
  router.all("/skills/:name", methodNotAllowed);
  router.all("/skills/:name/:action", methodNotAllowed);

  router.get("/workflows", (_req, res) =>
    res.json({ ...listWorkflows(), drift: workspaceDrift(db) }),
  );
  router.post("/workflows", (req, res) => {
    const created = createWorkflow(req.body);
    recordWorkspaceRevision(
      db,
      "workflow",
      created.name,
      "created",
      created.description,
    );
    notifyWorkspace("workflow", created.name);
    res.status(201).json(created);
  });
  router.all("/workflows", methodNotAllowed);
  router.get("/workflows/:name", (req, res) =>
    res.json(loadWorkflow(req.params.name)),
  );
  router.post("/workflows/:name", (req, res) => {
    const result = saveWorkflow(
      { ...req.body, name: req.params.name },
      req.params.name,
    );
    recordWorkspaceRevision(
      db,
      "workflow",
      req.params.name,
      "updated",
      "stages or settings changed",
    );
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
    res.json(
      change === "deleted" ? result : { ...result, drift: workspaceDrift(db) },
    );
  });
  router.all("/workflows/:name", methodNotAllowed);
  router.all("/workflows/:name/:action", methodNotAllowed);

  router.get("/tickets", (_req, res) => {
    const scope = scopeFor(res);
    const tickets = listTickets(db);
    res.json({
      statuses: STATUSES,
      types: TICKET_TYPES,
      kinds: KINDS,
      tickets: scope
        ? tickets.filter((ticket: any) => scope.has(Number(ticket.id)))
        : tickets,
    });
  });
  router.post("/tickets", (req, res) => {
    // A new ticket has to land inside what they can see, or it would vanish the moment it was made.
    const scope = scopeFor(res);
    if (scope && !scope.has(Number(req.body?.parent_id)))
      return res
        .status(403)
        .json({ error: "a new ticket has to belong to one you can see" });
    const result = createTicket(db, {
      ...req.body,
      actor: actorFor(res, req.body.actor),
    });
    notify();
    res.status(201).json(result);
  });
  router.all("/tickets", methodNotAllowed);
  router.get("/activity", (req, res) => {
    const scope = scopeFor(res);
    const activity = listActivity(db, {
      limit: req.query.limit,
      before: req.query.before,
    });
    res.json(
      scope
        ? {
            ...activity,
            events: (activity.events || []).filter((event: any) =>
              scope.has(Number(event.ticket_id)),
            ),
          }
        : activity,
    );
  });
  router.all("/activity", methodNotAllowed);
  router.get("/search", (req, res) => {
    const query = typeof req.query.q === "string" ? req.query.q : "";
    const scope = scopeFor(res);
    const found = smartSearch(db, {
      _: ["smart-search", query],
      type: req.query.type,
      kind: req.query.kind,
      status: req.query.status,
      parent_for: req.query.parent_for,
      limit: req.query.limit,
    });
    res.json(
      scope && Array.isArray(found?.results)
        ? {
            ...found,
            results: found.results.filter((item: any) =>
              scope.has(Number(item.ticket?.id ?? item.ticket_id ?? item.id)),
            ),
          }
        : found,
    );
  });
  router.all("/search", methodNotAllowed);

  router.get("/tickets/:id", (req, res) => {
    if (outOfScope(res, Number(req.params.id))) return;
    res.json(ticketWithGuidance(db, Number(req.params.id)));
  });
  router.delete("/tickets/:id", (req, res) => {
    if (outOfScope(res, Number(req.params.id))) return;
    const result = deleteTicket(db, Number(req.params.id), {
      cascade: req.query.cascade === "true",
      actor: actorFor(res),
    });
    notify();
    res.json(result);
  });
  router.post("/tickets/:id/:action", (req, res) => {
    const id = Number(req.params.id);
    if (outOfScope(res, id)) return;
    const { action } = req.params;
    const body = req.body;
    let result;
    if (action === "delete")
      result = deleteTicket(db, id, {
        ...body,
        actor: actorFor(res, body.actor),
      });
    else if (action === "approve")
      result = approve(db, id, actorFor(res, body.actor), body);
    else if (action === "start") result = start(db, id, body);
    else if (action === "hold")
      result = transition(db, id, "hold", "ticket.status_changed", body);
    else if (action === "comment") {
      const actor = actorFor(res, body.actor);
      result = commentTicket(db, id, { ...body, actor });
      notifyMentions(res, id, String(body.comment || ""), actor);
      options.onInteraction?.(id, {
        kind: "comment",
        note: String(body.comment || ""),
      });
    } else if (action === "questions") {
      const actor = actorFor(res, body.actor);
      result = setOpenQuestions(db, id, { ...body, actor });
      notifyMentions(
        res,
        id,
        `${String(body.questions || "")}\n${String(body.answer || "")}`,
        actor,
      );
      // Only an answer is news for the agent: it asked the question in the first place.
      if (body.answer !== undefined)
        options.onInteraction?.(id, {
          kind: "question-answered",
          note: `${String(body.question || "")}\n${String(body.answer || "")}`.trim(),
        });
    } else if (action === "local-review") {
      result = localReview(db, id, {
        ...body,
        actor: actorFor(res, body.actor),
      });
      // Either answer at review is the start of the next step, not the end of the work.
      const reviewed = String(body.status || "");
      if (reviewed === "changes_requested" || reviewed === "confirmed")
        options.onInteraction?.(id, {
          kind: "local-review",
          status: reviewed,
          note: String(body.description || ""),
        });
    } else if (action === "review")
      result = transition(db, id, "in_review", "ticket.review_requested", body);
    else if (action === "close")
      result = transition(db, id, "closed", "ticket.closed", body);
    else if (action === "cancel")
      result = transition(db, id, "cancelled", "ticket.status_changed", body);
    else if (action === "handoff") {
      result = handoffTicket(db, {
        ...body,
        ticket_id: id,
        actor: actorFor(res, body.actor),
      });
      context.onMention?.(result.memberId, result.mention);
    } else if (action === "update") result = updateTicket(db, id, body);
    else if (action === "progress") result = updateProgress(db, id, body);
    else if (action === "progress-log") result = progressLog(db, id, body);
    else if (action === "move") result = moveTicket(db, id, body.status, body);
    else if (action === "pr") result = updatePr(db, id, body);
    else if (action === "pipeline") result = updatePipeline(db, id, body);
    else if (action === "action-log") result = actionLog(db, id, body);
    else if (action === "reload")
      result = reloadWorkspace(db, id, {
        ...body,
        actor: actorFor(res, body.actor),
      });
    else return res.status(404).json({ error: "unknown action" });
    notify();
    res.json(result);
  });
  router.post("/tickets/:id", (_req, res) =>
    res.status(404).json({ error: "unknown action" }),
  );
  router.all("/tickets/:id", methodNotAllowed);
  router.all("/tickets/:id/:action", methodNotAllowed);
  router.use((_req, res) => res.status(404).json({ error: "not found" }));

  return router;
}
