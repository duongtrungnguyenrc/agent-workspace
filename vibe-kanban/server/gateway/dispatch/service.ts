import { randomUUID } from "node:crypto";
import { createDispatchContext, renderDispatchPrompt } from "./context.ts";
import { createDispatchRepository } from "./repository.ts";
import { createClaimService } from "./claims.ts";

export function createDispatchService(options: {
  db: any;
  deps: Record<string, any>;
  persistence: any;
  runtimes: any;
  routing: any;
  registry: any;
  maxConcurrency?: number;
  operations?: any;
  /**
   * Deciding how a ticket should be worked, before any agent starts on it. Optional: without it, dispatch behaves
   * as it always did and the caller says what the shape is.
   */
  elect?: (ticketId: number) => Promise<{
    kind?: string | null;
    workflow?: string | null;
    skills?: string[];
    specialists?: { key: string; focus: string }[];
  } | null>;
}) {
  const { db, deps, persistence, runtimes, routing, registry } = options;
  const repository = createDispatchRepository(db);
  // Turn-taking on a session. A workspace with no members never meets it: maySteer(…, null) always says yes.
  const claims = deps.memberById
    ? createClaimService(db, { memberById: deps.memberById })
    : null;
  const contextBuilder = createDispatchContext(deps, db);
  const workerId = `server-${process.pid}-${randomUUID().slice(0, 8)}`;
  const maxConcurrency = Math.max(
    1,
    Math.min(Number(options.maxConcurrency || 3), 8),
  );
  const launchInputs = new Map<string, { prompt: string; model?: string }>();

  const limitContext = (run: any) => {
    const route = db
      .prepare(
        "SELECT payload FROM gateway_run_events WHERE run_id=? AND type='route.selected' ORDER BY sequence DESC LIMIT 1",
      )
      .get(run.id) as any;
    const decision = route ? JSON.parse(route.payload || "{}") : {};
    return {
      providerId: run.providerId,
      modelId: run.modelId,
      runtimeId: run.runtimeId,
      policyId: decision.policyId,
      runId: run.id,
    };
  };
  const withCurrentLimits = (run: any) => {
    const context = limitContext(run);
    options.operations?.assertAllowed(context);
    const settings = options.operations?.settings(context) || {};
    const contextSnapshot = {
      ...run.contextSnapshot,
      dispatch: {
        ...run.contextSnapshot?.dispatch,
        timeoutMs: settings.timeoutMs,
        maxRetries: settings.maxRetries,
      },
    };
    persistence.setRunContext(run.id, contextSnapshot);
    return { context, settings, run: persistence.run(run.id) };
  };

  const addTicketEvent = (ticketId: number, type: string, payload: any) => {
    db.prepare(
      "INSERT INTO ticket_events(ticket_id,type,actor,payload,created_at) VALUES (?,?,?,?,?)",
    ).run(
      ticketId,
      type,
      "agent",
      JSON.stringify(payload),
      new Date().toISOString(),
    );
  };

  function resolveTarget(input: any) {
    const providerFor = (modelId?: string) =>
      modelId ? registry.resolve(modelId).model.providerId : undefined;
    if (input.policyId) {
      const active = [
        ...db
          .prepare(
            "SELECT run.runtime_id AS id,COUNT(*) AS count FROM gateway_execution_leases lease JOIN gateway_runs run ON run.id=lease.run_id WHERE lease.state IN ('leased','running') AND run.runtime_id IS NOT NULL GROUP BY run.runtime_id",
          )
          .all(),
        ...db
          .prepare(
            "SELECT run.model_id AS id,COUNT(*) AS count FROM gateway_execution_leases lease JOIN gateway_runs run ON run.id=lease.run_id WHERE lease.state IN ('leased','running') AND run.model_id IS NOT NULL GROUP BY run.model_id",
          )
          .all(),
      ];
      const decision = routing.preview({ policyId: input.policyId, active });
      return {
        runtimeId: decision.selected.runtimeId || input.runtimeId || "codex",
        modelId: decision.selected.modelId,
        providerId: providerFor(decision.selected.modelId),
        decision,
      };
    }
    if (input.routeId) {
      const resolved = registry.resolve(input.routeId);
      return {
        runtimeId: input.runtimeId || "codex",
        modelId: resolved.model.id,
        providerId: resolved.model.providerId,
        routeId: input.routeId,
        decision: {
          mode: "manual",
          selected: {
            modelId: resolved.model.id,
            runtimeId: input.runtimeId || "codex",
          },
          candidates: [],
          reason: "manual route pinned by user",
        },
      };
    }
    return {
      runtimeId: input.runtimeId || "codex",
      modelId: input.modelId,
      providerId: providerFor(input.modelId),
      decision: {
        mode: "manual",
        selected: {
          modelId: input.modelId,
          runtimeId: input.runtimeId || "codex",
        },
        candidates: [],
        reason: "manual runtime/model pinned by user",
      },
    };
  }

  function createExecution(
    input: any,
    context: any,
    role: string,
    specialistKey: string | undefined,
    parentLeaseId: string | undefined,
    index: number,
  ): any {
    const idempotencyKey = `${input.idempotencyKey}:${role}:${specialistKey || index}`;
    const existing = repository.byKey(idempotencyKey);
    if (existing) return existing;
    const target = resolveTarget(
      role === "specialist"
        ? { ...input, ...(input.specialists[index] || {}) }
        : input,
    );
    options.operations?.assertAllowed(
      {
        providerId: target.providerId,
        runtimeId: target.runtimeId,
        modelId: target.modelId,
        policyId: input.policyId,
      },
      { skipConcurrency: true },
    );
    const limitSettings =
      options.operations?.settings({
        providerId: target.providerId,
        runtimeId: target.runtimeId,
        modelId: target.modelId,
        policyId: input.policyId,
      }) || {};
    const continuing =
      role === "primary" && input.conversationId
        ? persistence.repository.conversation(input.conversationId)
        : null;
    const conversation =
      continuing ||
      persistence.createConversation({
        title: `VK-${input.ticketId} ${role}${specialistKey ? `: ${specialistKey}` : ""}`,
        ticketId: input.ticketId,
      });
    try {
      const run = persistence.startRun({
        conversationId: conversation.id,
        ticketId: input.ticketId,
        kind: "agent",
        providerId: target.providerId,
        runtimeId: target.runtimeId,
        modelId: target.modelId,
        routeId: target.routeId,
        idempotencyKey,
        contextSnapshot: {
          ...context,
          dispatch: {
            role,
            specialistKey,
            parentLeaseId,
            request: input.prompt || "Execute the approved plan.",
            timeoutMs: limitSettings.timeoutMs,
            maxRetries: limitSettings.maxRetries,
          },
        },
      });
      persistence.appendEvent(run.id, "route.selected", target.decision);
      const session = persistence.startSession({
        runId: run.id,
        runtimeId: target.runtimeId,
        workspaceId:
          role === "specialist"
            ? input.specialistWorkspaceId
            : input.workspaceId,
      });
      const attempt =
        role === "specialist"
          ? Number(
              (repository
                .forTicket(input.ticketId)
                .filter(
                  (item: any) =>
                    item.parentLeaseId === parentLeaseId &&
                    item.specialistKey === specialistKey,
                )
                .at(-1)?.attempt || 0) + 1,
            )
          : 1;
      const lease = repository.create({
        runId: run.id,
        ticketId: input.ticketId,
        role,
        specialistKey,
        parentLeaseId,
        idempotencyKey,
        attempt,
        priority: role === "primary" ? 20 : role === "specialist" ? 10 : 0,
      });
      if (!lease) throw new Error("execution lease could not be created");
      launchInputs.set(lease.id, {
        prompt: renderDispatchPrompt(
          context,
          input.prompt,
          role,
          specialistKey,
        ),
        model: target.modelId,
      });
      persistence.appendEvent(run.id, "dispatch.queued", {
        leaseId: lease.id,
        role,
        specialistKey,
      });
      addTicketEvent(input.ticketId, "gateway.dispatch_queued", {
        lease_id: lease.id,
        run_id: run.id,
        conversation_id: conversation.id,
        role,
        specialist_key: specialistKey || null,
        session_id: session.id,
      });
      return lease;
    } catch (error) {
      db.prepare(
        "DELETE FROM ticket_events WHERE ticket_id=? AND json_extract(payload,'$.conversation_id')=?",
      ).run(input.ticketId, conversation.id);
      db.prepare("DELETE FROM gateway_conversations WHERE id=?").run(
        conversation.id,
      );
      throw error;
    }
  }

  async function launch(lease: any) {
    let run = persistence.run(lease.runId);
    const session = persistence.repository.sessionForRun(run.id);
    const stored = launchInputs.get(lease.id);
    const specialistResults =
      lease.role === "aggregation"
        ? repository
            .forTicket(lease.ticketId)
            .filter(
              (item: any) =>
                item.role === "specialist" &&
                item.parentLeaseId === lease.parentLeaseId,
            )
            .map((item: any) => ({
              specialist: item.specialistKey,
              state: item.state,
              output: persistence
                .events(item.runId)
                .filter((event: any) => event.type === "output.delta")
                .map((event: any) => event.payload.delta)
                .join(""),
            }))
        : [];
    const prompt =
      stored?.prompt ||
      renderDispatchPrompt(
        run.contextSnapshot,
        run.contextSnapshot?.dispatch?.request ||
          "Continue the approved dispatch.",
        lease.role,
        lease.specialistKey,
      );
    const effectivePrompt = specialistResults.length
      ? `${prompt}\n\nSpecialist results:\n${JSON.stringify(specialistResults, null, 2)}`
      : prompt;
    try {
      run = withCurrentLimits(run).run;
    } catch (error) {
      persistence.appendEvent(run.id, "limit.rejected", {
        message: error instanceof Error ? error.message : String(error),
        code: (error as any)?.code,
      });
      if ((error as any)?.code === "concurrency_exceeded") {
        repository.transition(lease.id, "expired");
        repository.transition(lease.id, "pending");
        return;
      }
      persistence.cancelRun(run.id);
      repository.transition(lease.id, "cancelled");
      return;
    }
    repository.transition(lease.id, "running", {
      leasedBy: workerId,
      leaseExpiresAt: new Date(Date.now() + 30 * 60_000).toISOString(),
    });
    persistence.appendEvent(run.id, "dispatch.started", {
      leaseId: lease.id,
      role: lease.role,
      specialistKey: lease.specialistKey,
    });
    try {
      await runtimes.launch({
        sessionId: session.id,
        prompt: effectivePrompt,
        model: stored?.model || run.modelId,
        resumeId: session.resumeId,
      });
      const timeoutMs = Number(run.contextSnapshot?.dispatch?.timeoutMs || 0);
      if (timeoutMs > 0) {
        const timer = setTimeout(() => {
          const current = persistence.run(run.id);
          if (
            !["completed", "failed", "cancelled", "orphaned"].includes(
              current.status,
            )
          ) {
            const reason = `runtime timeout of ${timeoutMs}ms exceeded`;
            persistence.appendEvent(run.id, "limit.exceeded", { reason });
            options.operations?.recordExceeded({ reason, runId: run.id });
            persistence.cancelRun(run.id);
            if (repository.get(lease.id)?.state === "running")
              repository.transition(lease.id, "cancelled");
          }
        }, timeoutMs);
        timer.unref();
      }
    } catch (error) {
      const current = persistence.session(session.id);
      if (current.status === "queued")
        persistence.transitionSession(session.id, "starting");
      if (
        ["starting", "running", "waiting_for_input"].includes(
          persistence.session(session.id).status,
        )
      )
        persistence.transitionSession(session.id, "failed");
      repository.transition(lease.id, "failed");
      persistence.appendEvent(run.id, "run.error", {
        code: "dispatch_launch_failed",
        message: error instanceof Error ? error.message : String(error),
        retryable: true,
      });
      throw error;
    }
  }

  async function pump() {
    repository.reconcileRuns();
    for (const lease of db
      .prepare(
        "SELECT * FROM gateway_execution_leases WHERE state IN ('completed','failed','cancelled')",
      )
      .all()
      .map((row: any) => repository.get(row.id))
      .filter(Boolean)) {
      const recorded = db
        .prepare(
          "SELECT 1 FROM ticket_events WHERE ticket_id=? AND type='gateway.dispatch_terminal' AND json_extract(payload,'$.lease_id')=? LIMIT 1",
        )
        .get(lease.ticketId, lease.id);
      if (!recorded)
        addTicketEvent(lease.ticketId, "gateway.dispatch_terminal", {
          lease_id: lease.id,
          run_id: lease.runId,
          role: lease.role,
          specialist_key: lease.specialistKey,
          outcome: lease.state,
        });
    }
    for (const lease of repository.staleRunning()) {
      try {
        persistence.cancelRun(lease.runId);
      } catch {}
      if (repository.get(lease.id)?.state === "running")
        repository.transition(lease.id, "cancelled");
    }
    repository.expire();
    const claimed = repository.claim(maxConcurrency, workerId, 30 * 60_000);
    for (const lease of claimed)
      try {
        await launch(lease);
      } catch {}
    return claimed;
  }

  return {
    repository,
    contextBuilder,
    /**
     * Local review asked for changes, so the agent picks the work back up itself. It continues the conversation the
     * last implementation used, which means the same agent thread and the same workspace rather than a stranger
     * starting over. Nothing happens when the ticket was never dispatched, or when its agent is still working.
     */
    /**
     * Tells the agent working on a ticket what a person just did, in the session it is already in. A decision recorded
     * only in the database is a decision the agent finds out about by accident, or not at all: an approval, an answered
     * question or review feedback is meant for whoever is doing the work right now.
     *
     * Returns what happened, so the caller can fall back to starting a run when nobody was listening.
     */
    notifyTicket(ticketId: number, message: string) {
      const live = repository
        .forTicket(ticketId)
        .filter((lease: any) => ["leased", "running"].includes(lease.state))
        .map((lease: any) => persistence.repository.sessionForRun(lease.runId))
        .filter(
          (session: any) =>
            session &&
            ["running", "waiting_for_input"].includes(session.status),
        );
      if (!live.length) return { delivered: 0 };
      let delivered = 0;
      for (const session of live) {
        try {
          runtimes.input(session.id, message);
          persistence.appendEvent(
            persistence.repository.session(session.id).runId,
            "input.delivered",
            { source: "ticket", message: message.slice(0, 2_000) },
          );
          delivered += 1;
        } catch {
          // A session that is between runs cannot be told anything; the caller decides what to do about that.
        }
      }
      return { delivered };
    },
    /**
     * Picks the work back up in the session that did it, rather than leaving a ticket waiting for someone to tell the
     * agent what happened at review. It continues the conversation the implementation ran in, which means the same
     * agent thread and the same workspace. Nothing happens when the ticket was never dispatched, or when its agent is
     * still working, so a live run never has a second one piled onto it.
     */
    async continueAfterReview(ticketId: number, prompt: string) {
      const leases = repository
        .forTicket(ticketId)
        .filter((lease: any) => lease.role === "primary")
        .sort((a: any, b: any) =>
          String(b.createdAt).localeCompare(String(a.createdAt)),
        );
      const last = leases[0];
      if (!last) return null;
      if (["pending", "leased", "running"].includes(last.state)) return null;
      const run = persistence.run(last.runId);
      const session = persistence.repository.sessionForRun(last.runId);
      if (!run || !session) return null;
      const snapshot = run.contextSnapshot?.dispatch || {};
      return this.dispatch(ticketId, {
        conversationId: run.conversationId,
        workspaceId: session.workspaceId,
        runtimeId: run.runtimeId,
        modelId: run.modelId,
        routeId: run.routeId,
        policyId: snapshot.policyId,
        idempotencyKey: randomUUID(),
        prompt,
      });
    },
    async changesRequested(ticketId: number, note: string) {
      return this.continueAfterReview(
        ticketId,
        [
          "Local review asked for changes before this work can be committed.",
          note.trim()
            ? `What was asked for:\n${note.trim()}`
            : "No note was left, so read the ticket for what is missing.",
          "Make the changes on the same branch, verify them, then request local review again.",
        ].join("\n\n"),
      );
    },
    /** Confirmation opens the gate the workflow was waiting on, so the agent carries the ticket to its end. */
    async reviewConfirmed(ticketId: number, note: string) {
      return this.continueAfterReview(
        ticketId,
        [
          "Local review is confirmed, so the gate that was blocking this work is open.",
          note.trim() ? `The reviewer said:\n${note.trim()}` : "",
          "Continue the workflow from where it stopped: record the commits, open the pull request, and take the ticket to its next state. Do not redo work that is already done.",
        ]
          .filter(Boolean)
          .join("\n\n"),
      );
    },
    async dispatch(ticketId: number, input: any) {
      /**
       * Nothing said what shape this work has, so the elector decides rather than a person. Its answer is advice
       * about how to split the work — the gates a person approves at are untouched, and a caller who already knows
       * what it wants is never overruled.
       */
      if (
        options.elect &&
        !Array.isArray(input.specialists) &&
        input.elect !== false
      ) {
        try {
          const decided = await options.elect(ticketId);
          if (decided) {
            input = {
              ...input,
              specialists: decided.specialists || [],
              skills: input.skills || decided.skills,
              electedKind: decided.kind || null,
              electedWorkflow: decided.workflow || null,
            };
          }
        } catch {
          // A workspace with no model configured still dispatches; it just does so undivided.
        }
      }
      const installed =
        typeof deps.listSkills === "function"
          ? new Set(deps.listSkills().skills.map((skill: any) => skill.name))
          : new Set<string>();
      const defaultSkills = ["task-implementer", "vibe-kanban"].filter((name) =>
        installed.has(name),
      );
      const context = contextBuilder.build(
        ticketId,
        input.skills || defaultSkills,
      );
      const workspace = input.workspaceId
        ? persistence.workspace(input.workspaceId)
        : persistence.selectWorkspace(input.workspace || {});
      const specialists = Array.isArray(input.specialists)
        ? input.specialists.slice(0, 3)
        : [];
      const specialistWorkspace = specialists.length
        ? persistence.selectWorkspace({
            root: workspace.root,
            permissionMode: "read-only",
            networkMode: workspace.networkMode,
            approvalMode: workspace.approvalMode,
            reasoningEffort: workspace.reasoningEffort,
            webSearch: workspace.webSearch,
          })
        : workspace;
      const normalized = {
        ...input,
        ticketId,
        workspaceId: workspace.id,
        specialistWorkspaceId: specialistWorkspace.id,
        idempotencyKey: input.idempotencyKey || randomUUID(),
        specialists,
      };
      const previous = repository.byKey(
        `${normalized.idempotencyKey}:primary:0`,
      );
      const electionNote =
        input.electedKind || input.electedWorkflow || specialists.length
          ? {
              kind: input.electedKind || null,
              workflow: input.electedWorkflow || null,
              specialists: specialists.map((item: any) => item.key),
            }
          : null;
      const created: any[] = [];
      let primary: any;
      try {
        primary =
          previous ||
          createExecution(
            normalized,
            context,
            "primary",
            undefined,
            undefined,
            0,
          );
        if (!previous) created.push(primary);
        if (!primary) throw new Error("primary execution could not be created");
        // Written where a person watching can read what was decided and why, before anything acts on it.
        if (electionNote && !previous)
          persistence.appendEvent(primary.runId, "work.elected", electionNote);
        normalized.specialists.forEach((specialist: any, index: number) => {
          const before = repository.byKey(
            `${normalized.idempotencyKey}:specialist:${String(specialist.key || `specialist-${index + 1}`)}`,
          );
          const lease = createExecution(
            normalized,
            context,
            "specialist",
            String(specialist.key || `specialist-${index + 1}`),
            primary.id,
            index,
          );
          if (!before) created.push(lease);
        });
        if (normalized.specialists.length) {
          const before = repository.byKey(
            `${normalized.idempotencyKey}:aggregation:0`,
          );
          const lease = createExecution(
            normalized,
            context,
            "aggregation",
            undefined,
            primary.id,
            0,
          );
          if (!before) created.push(lease);
        }
      } catch (error) {
        for (const lease of created.reverse()) {
          const run = persistence.run(lease.runId);
          db.prepare(
            "DELETE FROM ticket_events WHERE ticket_id=? AND (json_extract(payload,'$.lease_id')=? OR json_extract(payload,'$.run_id')=?)",
          ).run(ticketId, lease.id, lease.runId);
          db.prepare("DELETE FROM gateway_conversations WHERE id=?").run(
            run.conversationId,
          );
          launchInputs.delete(lease.id);
        }
        throw error;
      }
      await pump();
      return {
        primary: repository.get(primary.id),
        executions: repository.forTicket(ticketId).map((lease: any) => ({
          ...lease,
          conversationId: persistence.run(lease.runId).conversationId,
          sessionId:
            persistence.repository.sessionForRun(lease.runId)?.id || null,
        })),
        idempotent: Boolean(previous),
      };
    },
    executions(ticketId: number) {
      const ticket = contextBuilder.ticket(ticketId);
      if (ticket.type !== "task")
        throw new Error("only task tickets have executions");
      repository.reconcileRuns();
      return repository.forTicket(ticketId).map((lease: any) => ({
        ...lease,
        conversationId: persistence.run(lease.runId).conversationId,
        sessionId:
          persistence.repository.sessionForRun(lease.runId)?.id || null,
      }));
    },
    async cancel(id: string) {
      const lease = repository.get(id);
      if (!lease) throw new Error("execution lease not found");
      persistence.cancelRun(lease.runId);
      const current = repository.get(id);
      if (
        current &&
        ["pending", "leased", "running", "expired"].includes(current.state)
      )
        repository.transition(id, "cancelled");
      return repository.get(id);
    },
    async retry(id: string, key: string = randomUUID()) {
      const lease = repository.get(id);
      if (!lease) throw new Error("execution lease not found");
      const original = persistence.run(lease.runId);
      const current = withCurrentLimits(original);
      const maxRetries = current.settings.maxRetries;
      const retryState = repository.retryState(lease.runId) as any;
      if (
        maxRetries !== null &&
        maxRetries !== undefined &&
        Number(retryState.retries) >= Number(maxRetries)
      )
        throw new Error(`retry limit of ${maxRetries} reached`);
      const run = persistence.retryRun(lease.runId, {
        idempotencyKey: key,
        contextSnapshot: current.run.contextSnapshot,
      });
      const session = persistence.repository.sessionForRun(lease.runId);
      persistence.startSession({
        runId: run.id,
        runtimeId: run.runtimeId,
        workspaceId: session.workspaceId,
        resumeId: session.resumeId,
      });
      const next = repository.create({
        runId: run.id,
        ticketId: lease.ticketId,
        role: lease.role,
        specialistKey: lease.specialistKey,
        parentLeaseId: lease.parentLeaseId,
        idempotencyKey: key,
        attempt: Number(retryState.maxAttempt) + 1,
        priority: lease.priority,
      });
      if (!next) throw new Error("retry lease could not be created");
      if (lease.role === "primary")
        repository.reparentDependents(lease.id, next.id);
      launchInputs.set(next.id, {
        prompt: "Retry the previous execution using the persisted context.",
        model: run.modelId,
      });
      await pump();
      return repository.get(next.id);
    },
    async resume(id: string) {
      const lease = repository.get(id);
      if (!lease) throw new Error("execution lease not found");
      const session = persistence.repository.sessionForRun(lease.runId);
      if (!["interrupted", "orphaned"].includes(session.status))
        throw new Error("execution is not resumable");
      if (lease.state !== "expired")
        throw new Error("execution lease is not ready to resume");
      const current = withCurrentLimits(persistence.run(lease.runId));
      repository.transition(id, "pending");
      launchInputs.set(id, {
        prompt: "Continue the interrupted ticket execution.",
        model: current.run.modelId,
      });
      await pump();
      return repository.get(id);
    },
    /**
     * Sends to a live agent. Steering is one person at a time, checked here rather than only in the interface,
     * because a second browser tab is not a boundary. `actor` is who is sending, so the transcript and the agent
     * both know which person is talking; a workspace with no members passes null and nothing changes for them.
     */
    async input(
      id: string,
      value: string,
      requestId?: string,
      actor?: { id: string; displayName: string; role: string } | null,
    ) {
      const lease = repository.get(id);
      if (!lease) throw new Error("execution lease not found");
      const session = persistence.repository.sessionForRun(lease.runId);
      const allowed = claims?.maySteer(session.id, actor || null);
      if (allowed && !allowed.ok) throw new Error(allowed.reason);
      if (actor)
        persistence.appendEvent(lease.runId, "input.attributed", {
          memberId: actor.id,
          displayName: actor.displayName,
          requestId: requestId || null,
        });
      return requestId
        ? persistence.answerInput(session.id, requestId, value)
        : runtimes.input(session.id, value);
    },
    claims,
    heartbeatRun(runId: string) {
      repository.heartbeatRun(runId, 30 * 60_000);
    },
    pump,
  };
}
