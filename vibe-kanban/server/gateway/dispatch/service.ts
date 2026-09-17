import { randomUUID } from "node:crypto";
import { createDispatchContext, renderDispatchPrompt } from "./context.ts";
import { createDispatchRepository } from "./repository.ts";

export function createDispatchService(options: {
  db: any;
  deps: Record<string, any>;
  persistence: any;
  runtimes: any;
  routing: any;
  registry: any;
  maxConcurrency?: number;
}) {
  const { db, deps, persistence, runtimes, routing, registry } = options;
  const repository = createDispatchRepository(db);
  const contextBuilder = createDispatchContext(deps, db);
  const workerId = `server-${process.pid}-${randomUUID().slice(0, 8)}`;
  const maxConcurrency = Math.max(1, Math.min(Number(options.maxConcurrency || 3), 8));
  const launchInputs = new Map<string, { prompt: string; model?: string }>();

  const addTicketEvent = (ticketId: number, type: string, payload: any) => {
    db.prepare("INSERT INTO ticket_events(ticket_id,type,actor,payload,created_at) VALUES (?,?,?,?,?)")
      .run(ticketId, type, "agent", JSON.stringify(payload), new Date().toISOString());
  };

  function resolveTarget(input: any) {
    if (input.policyId) {
      const active = [
        ...db.prepare("SELECT run.runtime_id AS id,COUNT(*) AS count FROM gateway_execution_leases lease JOIN gateway_runs run ON run.id=lease.run_id WHERE lease.state IN ('leased','running') AND run.runtime_id IS NOT NULL GROUP BY run.runtime_id").all(),
        ...db.prepare("SELECT run.model_id AS id,COUNT(*) AS count FROM gateway_execution_leases lease JOIN gateway_runs run ON run.id=lease.run_id WHERE lease.state IN ('leased','running') AND run.model_id IS NOT NULL GROUP BY run.model_id").all(),
      ];
      const decision = routing.preview({ policyId: input.policyId, active });
      return { runtimeId: decision.selected.runtimeId || input.runtimeId || "codex", modelId: decision.selected.modelId, decision };
    }
    if (input.routeId) {
      const resolved = registry.resolve(input.routeId);
      return { runtimeId: input.runtimeId || "codex", modelId: resolved.model.id, routeId: input.routeId, decision: { mode: "manual", selected: { modelId: resolved.model.id, runtimeId: input.runtimeId || "codex" }, candidates: [], reason: "manual route pinned by user" } };
    }
    return { runtimeId: input.runtimeId || "codex", modelId: input.modelId, decision: { mode: "manual", selected: { modelId: input.modelId, runtimeId: input.runtimeId || "codex" }, candidates: [], reason: "manual runtime/model pinned by user" } };
  }

  function createExecution(input: any, context: any, role: string, specialistKey: string | undefined, parentLeaseId: string | undefined, index: number): any {
    const idempotencyKey = `${input.idempotencyKey}:${role}:${specialistKey || index}`;
    const existing = repository.byKey(idempotencyKey);
    if (existing) return existing;
    const target = resolveTarget(role === "specialist" ? { ...input, ...(input.specialists[index] || {}) } : input);
    const conversation = persistence.createConversation({ title: `VK-${input.ticketId} ${role}${specialistKey ? `: ${specialistKey}` : ""}`, ticketId: input.ticketId });
    try {
      const run = persistence.startRun({ conversationId: conversation.id, ticketId: input.ticketId, kind: "agent", runtimeId: target.runtimeId, modelId: target.modelId, routeId: target.routeId, idempotencyKey, contextSnapshot: { ...context, dispatch: { role, specialistKey, parentLeaseId, request: input.prompt || "Execute the approved plan." } } });
      persistence.appendEvent(run.id, "route.selected", target.decision);
      const session = persistence.startSession({ runId: run.id, runtimeId: target.runtimeId, workspaceId: role === "specialist" ? input.specialistWorkspaceId : input.workspaceId });
      const attempt = role === "specialist" ? Number((repository.forTicket(input.ticketId).filter((item: any) => item.parentLeaseId === parentLeaseId && item.specialistKey === specialistKey).at(-1)?.attempt || 0) + 1) : 1;
      const lease = repository.create({ runId: run.id, ticketId: input.ticketId, role, specialistKey, parentLeaseId, idempotencyKey, attempt, priority: role === "primary" ? 20 : role === "specialist" ? 10 : 0 });
      if (!lease) throw new Error("execution lease could not be created");
      launchInputs.set(lease.id, { prompt: renderDispatchPrompt(context, input.prompt, role, specialistKey), model: target.modelId });
      persistence.appendEvent(run.id, "dispatch.queued", { leaseId: lease.id, role, specialistKey });
      addTicketEvent(input.ticketId, "gateway.dispatch_queued", { lease_id: lease.id, run_id: run.id, conversation_id: conversation.id, role, specialist_key: specialistKey || null, session_id: session.id });
      return lease;
    } catch (error) {
      db.prepare("DELETE FROM ticket_events WHERE ticket_id=? AND json_extract(payload,'$.conversation_id')=?").run(input.ticketId, conversation.id);
      db.prepare("DELETE FROM gateway_conversations WHERE id=?").run(conversation.id);
      throw error;
    }
  }

  async function launch(lease: any) {
    const run = persistence.run(lease.runId);
    const session = persistence.repository.sessionForRun(run.id);
    const stored = launchInputs.get(lease.id);
    const specialistResults = lease.role === "aggregation"
      ? repository.forTicket(lease.ticketId).filter((item: any) => item.role === "specialist" && item.parentLeaseId === lease.parentLeaseId).map((item: any) => ({ specialist: item.specialistKey, state: item.state, output: persistence.events(item.runId).filter((event: any) => event.type === "output.delta").map((event: any) => event.payload.delta).join("") }))
      : [];
    const prompt = stored?.prompt || renderDispatchPrompt(run.contextSnapshot, run.contextSnapshot?.dispatch?.request || "Continue the approved dispatch.", lease.role, lease.specialistKey);
    const effectivePrompt = specialistResults.length ? `${prompt}\n\nSpecialist results:\n${JSON.stringify(specialistResults, null, 2)}` : prompt;
    repository.transition(lease.id, "running", { leasedBy: workerId, leaseExpiresAt: new Date(Date.now() + 30 * 60_000).toISOString() });
    persistence.appendEvent(run.id, "dispatch.started", { leaseId: lease.id, role: lease.role, specialistKey: lease.specialistKey });
    try {
      await runtimes.launch({ sessionId: session.id, prompt: effectivePrompt, model: stored?.model || run.modelId, resumeId: session.resumeId });
    } catch (error) {
      const current = persistence.session(session.id);
      if (current.status === "queued") persistence.transitionSession(session.id, "starting");
      if (["starting", "running", "waiting_for_input"].includes(persistence.session(session.id).status)) persistence.transitionSession(session.id, "failed");
      repository.transition(lease.id, "failed");
      persistence.appendEvent(run.id, "run.error", { code: "dispatch_launch_failed", message: error instanceof Error ? error.message : String(error), retryable: true });
      throw error;
    }
  }

  async function pump() {
    repository.reconcileRuns();
    for (const lease of db.prepare("SELECT * FROM gateway_execution_leases WHERE state IN ('completed','failed','cancelled')").all().map((row: any) => repository.get(row.id)).filter(Boolean)) {
      const recorded = db.prepare("SELECT 1 FROM ticket_events WHERE ticket_id=? AND type='gateway.dispatch_terminal' AND json_extract(payload,'$.lease_id')=? LIMIT 1").get(lease.ticketId, lease.id);
      if (!recorded) addTicketEvent(lease.ticketId, "gateway.dispatch_terminal", { lease_id: lease.id, run_id: lease.runId, role: lease.role, specialist_key: lease.specialistKey, outcome: lease.state });
    }
    for (const lease of repository.staleRunning()) {
      try { persistence.cancelRun(lease.runId); } catch {}
      if (repository.get(lease.id)?.state === "running") repository.transition(lease.id, "cancelled");
    }
    repository.expire();
    const claimed = repository.claim(maxConcurrency, workerId, 30 * 60_000);
    await Promise.allSettled(claimed.map(launch));
    return claimed;
  }

  return {
    repository,
    contextBuilder,
    async dispatch(ticketId: number, input: any) {
      const installed = typeof deps.listSkills === "function" ? new Set(deps.listSkills().skills.map((skill: any) => skill.name)) : new Set<string>();
      const defaultSkills = ["task-implementer", "vibe-kanban"].filter((name) => installed.has(name));
      const context = contextBuilder.build(ticketId, input.skills || defaultSkills);
      const workspace = input.workspaceId ? persistence.workspace(input.workspaceId) : persistence.selectWorkspace(input.workspace || {});
      const specialists = Array.isArray(input.specialists) ? input.specialists.slice(0, 3) : [];
      const specialistWorkspace = specialists.length ? persistence.selectWorkspace({ root: workspace.root, permissionMode: "read-only", networkMode: workspace.networkMode, approvalMode: workspace.approvalMode }) : workspace;
      const normalized = { ...input, ticketId, workspaceId: workspace.id, specialistWorkspaceId: specialistWorkspace.id, idempotencyKey: input.idempotencyKey || randomUUID(), specialists };
      const previous = repository.byKey(`${normalized.idempotencyKey}:primary:0`);
      const created: any[] = [];
      let primary: any;
      try {
        primary = previous || createExecution(normalized, context, "primary", undefined, undefined, 0);
        if (!previous) created.push(primary);
        if (!primary) throw new Error("primary execution could not be created");
        normalized.specialists.forEach((specialist: any, index: number) => { const before=repository.byKey(`${normalized.idempotencyKey}:specialist:${String(specialist.key || `specialist-${index + 1}`)}`); const lease=createExecution(normalized, context, "specialist", String(specialist.key || `specialist-${index + 1}`), primary.id, index); if(!before)created.push(lease); });
        if (normalized.specialists.length) { const before=repository.byKey(`${normalized.idempotencyKey}:aggregation:0`); const lease=createExecution(normalized, context, "aggregation", undefined, primary.id, 0); if(!before)created.push(lease); }
      } catch (error) {
        for (const lease of created.reverse()) {
          const run = persistence.run(lease.runId);
          db.prepare("DELETE FROM ticket_events WHERE ticket_id=? AND (json_extract(payload,'$.lease_id')=? OR json_extract(payload,'$.run_id')=?)").run(ticketId, lease.id, lease.runId);
          db.prepare("DELETE FROM gateway_conversations WHERE id=?").run(run.conversationId);
          launchInputs.delete(lease.id);
        }
        throw error;
      }
      await pump();
      return { primary: repository.get(primary.id), executions: repository.forTicket(ticketId).map((lease: any) => ({ ...lease, conversationId: persistence.run(lease.runId).conversationId, sessionId: persistence.repository.sessionForRun(lease.runId)?.id || null })), idempotent: Boolean(previous) };
    },
    executions(ticketId: number) { const ticket = contextBuilder.ticket(ticketId); if (ticket.type !== "task") throw new Error("only task tickets have executions"); repository.reconcileRuns(); return repository.forTicket(ticketId).map((lease: any) => ({ ...lease, conversationId: persistence.run(lease.runId).conversationId, sessionId: persistence.repository.sessionForRun(lease.runId)?.id || null })); },
    async cancel(id: string) { const lease = repository.get(id); if (!lease) throw new Error("execution lease not found"); persistence.cancelRun(lease.runId); const current = repository.get(id); if (current && ["pending", "leased", "running", "expired"].includes(current.state)) repository.transition(id, "cancelled"); return repository.get(id); },
    async retry(id: string, key: string = randomUUID()) { const lease = repository.get(id); if (!lease) throw new Error("execution lease not found"); const run = persistence.retryRun(lease.runId, { idempotencyKey: key }); const session = persistence.repository.sessionForRun(lease.runId); persistence.startSession({ runId: run.id, runtimeId: run.runtimeId, workspaceId: session.workspaceId, resumeId: session.resumeId }); const next = repository.create({ runId: run.id, ticketId: lease.ticketId, role: lease.role, specialistKey: lease.specialistKey, parentLeaseId: lease.parentLeaseId, idempotencyKey: key, attempt: lease.attempt + 1, priority: lease.priority }); if (!next) throw new Error("retry lease could not be created"); launchInputs.set(next.id, { prompt: "Retry the previous execution using the persisted context.", model: run.modelId }); await pump(); return repository.get(next.id); },
    async resume(id: string) { const lease = repository.get(id); if (!lease) throw new Error("execution lease not found"); const session = persistence.repository.sessionForRun(lease.runId); if (!["interrupted", "orphaned"].includes(session.status)) throw new Error("execution is not resumable"); if (lease.state !== "expired") throw new Error("execution lease is not ready to resume"); repository.transition(id, "pending"); launchInputs.set(id, { prompt: "Continue the interrupted ticket execution.", model: persistence.run(lease.runId).modelId }); await pump(); return repository.get(id); },
    async input(id: string, value: string, requestId?: string) { const lease = repository.get(id); if (!lease) throw new Error("execution lease not found"); const session = persistence.repository.sessionForRun(lease.runId); return requestId ? persistence.answerInput(session.id, requestId, value) : runtimes.input(session.id, value); },
    heartbeatRun(runId: string) { repository.heartbeatRun(runId, 30 * 60_000); },
    pump,
  };
}
