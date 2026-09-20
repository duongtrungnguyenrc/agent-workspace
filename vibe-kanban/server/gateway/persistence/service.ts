import { realpathSync, statSync } from "node:fs";
import { resolve } from "node:path";
import { randomUUID } from "node:crypto";
import {
  assertTransition,
  canTransitionAgentSession,
  canTransitionProxyRun,
  isAgentSessionTerminal,
  isProxyRunTerminal,
} from "../state-machines.ts";
import { createGatewayRepository } from "./repository.ts";

export function createGatewayPersistence(
  db: any,
  emit: (event: any) => void = () => undefined,
  usageObserver: (run: any, usage: any) => void = () => undefined,
  /**
   * What the server knows about a run that the caller could not. Co-work is the case that matters: whether
   * another workspace is on this ticket is not the browser's business to assert, and a run started from the CLI
   * would otherwise never learn it. Applied here so every door into a run goes through the same enrichment.
   */
  enrichContext: (input: any) => any = (input) => input.contextSnapshot,
) {
  const repository = createGatewayRepository(db);
  const inputHandlers = new Map<
    string,
    (response: unknown, requestId: string) => void | Promise<void>
  >();
  const cancelHandlers = new Map<string, () => void | Promise<void>>();
  const runCancelHandlers = new Map<string, () => void | Promise<void>>();
  const requireConversation = (id: string) => {
    const value = repository.conversation(id);
    if (!value) throw new Error("conversation not found");
    return value;
  };
  const requireRun = (id: string) => {
    const value = repository.run(id);
    if (!value) throw new Error("run not found");
    return value;
  };
  const appendEvent = (runId: string, type: string, payload: any) => {
    const event = repository.appendEvent(runId, type, payload);
    emit(event);
    return event;
  };
  const transitionRun = (id: string, to: string) => {
    const current = requireRun(id);
    if (current.status === to) return current;
    if (current.kind === "proxy")
      assertTransition(
        "proxy run",
        current.status,
        to,
        canTransitionProxyRun as any,
      );
    else
      assertTransition(
        "agent run",
        current.status,
        to,
        canTransitionAgentSession as any,
      );
    const updated = repository.transitionRun(id, to);
    appendEvent(id, "run.status", { status: to });
    return updated;
  };
  return {
    repository,
    conversations() {
      return repository.listConversations();
    },
    conversation(id: string) {
      return requireConversation(id);
    },
    createConversation(input: any) {
      return repository.createConversation(input || {});
    },
    updateConversation(id: string, input: any) {
      return repository.updateConversation(id, input || {});
    },
    history(id: string, after = 0) {
      requireConversation(id);
      const runs = repository.listRuns(id);
      return {
        conversation: repository.conversation(id),
        messages: repository.messages(id, 0, 500),
        runs: runs.map((run: any) => ({
          ...run,
          session: repository.sessionForRun(run.id),
          usage: repository.usage(run.id),
          tools: repository.tools(run.id),
          events: repository.events(run.id, after, 1000),
        })),
      };
    },
    startRun(input: any) {
      requireConversation(input.conversationId);
      if (input.idempotencyKey) {
        const existing = repository.findRunByKey(input.idempotencyKey);
        if (existing) return existing;
      }
      const kind = input.kind === "agent" ? "agent" : "proxy";
      const created = repository.createRun({
        ...input,
        contextSnapshot: enrichContext(input),
        id: input.id || randomUUID(),
        kind,
        status: "queued",
      });
      if (!created) throw new Error("run could not be created");
      appendEvent(created.id, "run.status", { status: "queued" });
      return created;
    },
    run(id: string) {
      return requireRun(id);
    },
    setRunTarget(id: string, input: any) {
      requireRun(id);
      return repository.updateRunTarget(id, input);
    },
    setRunContext(id: string, contextSnapshot: any) {
      requireRun(id);
      return repository.updateRunContext(id, contextSnapshot);
    },
    transitionRun,
    retryRun(id: string, input: any = {}) {
      const original = requireRun(id);
      if (
        !(original.kind === "proxy"
          ? isProxyRunTerminal(original.status)
          : isAgentSessionTerminal(original.status))
      )
        throw new Error("only terminal runs can be retried");
      return this.startRun({
        ...original,
        ...input,
        id: input.id || randomUUID(),
        idempotencyKey: input.idempotencyKey || null,
        retryOf: id,
        status: "queued",
        createdAt: undefined,
        updatedAt: undefined,
        completedAt: undefined,
        cancelRequestedAt: undefined,
      });
    },
    cancelRun(id: string) {
      const run = requireRun(id);
      if (
        (run.kind === "proxy" && isProxyRunTerminal(run.status)) ||
        (run.kind === "agent" && isAgentSessionTerminal(run.status))
      )
        return run;
      repository.requestCancel(id);
      const runHandler = runCancelHandlers.get(id);
      if (runHandler) {
        Promise.resolve(runHandler()).catch(() => undefined);
        return transitionRun(id, "cancelled");
      }
      const agentSession = repository.sessionForRun(id);
      const handler = agentSession ? cancelHandlers.get(agentSession.id) : null;
      if (handler && agentSession) {
        if (
          agentSession.status !== "stopping" &&
          canTransitionAgentSession(agentSession.status, "stopping")
        )
          this.transitionSession(agentSession.id, "stopping");
        Promise.resolve(handler()).catch(() => undefined);
        return requireRun(id);
      }
      if (agentSession) {
        if (canTransitionAgentSession(agentSession.status, "cancelled"))
          this.transitionSession(agentSession.id, "cancelled");
        else {
          if (agentSession.status !== "stopping")
            this.transitionSession(agentSession.id, "stopping");
          this.transitionSession(agentSession.id, "cancelled");
        }
        return requireRun(id);
      }
      return transitionRun(id, "cancelled");
    },
    events(runId: string, after = 0, limit = 500) {
      requireRun(runId);
      return repository.events(runId, after, limit);
    },
    appendEvent,
    saveUsage(runId: string, value: any) {
      const run = requireRun(runId);
      for (const field of [
        "inputTokens",
        "cachedInputTokens",
        "outputTokens",
        "estimatedCostUsd",
        "latencyMs",
      ]) {
        if (
          value[field] !== undefined &&
          (!Number.isFinite(Number(value[field])) || Number(value[field]) < 0)
        )
          throw new Error(`${field} must be a non-negative number`);
      }
      const normalized = {
        ...value,
        totalTokens:
          Number(value.inputTokens || 0) + Number(value.outputTokens || 0),
      };
      const usage = repository.saveUsage(runId, normalized);
      appendEvent(runId, "usage.updated", usage);
      usageObserver(run, usage);
      return usage;
    },
    saveTool(value: any) {
      requireRun(value.runId);
      const tool = repository.saveTool(value);
      appendEvent(value.runId, "tool.activity", tool);
      return tool;
    },
    workspace(id: string) {
      const value = repository.workspace(id);
      if (!value) throw new Error("workspace not found");
      return value;
    },
    selectWorkspace(input: any) {
      const permissionMode = input.permissionMode || "workspace-write";
      const networkMode = input.networkMode || "restricted";
      const approvalMode = input.approvalMode || "on-request";
      if (
        !["read-only", "workspace-write", "full-workspace"].includes(
          permissionMode,
        )
      )
        throw new Error("invalid workspace permission mode");
      if (!["restricted", "enabled"].includes(networkMode))
        throw new Error("invalid workspace network mode");
      if (
        !["untrusted", "on-failure", "on-request", "never"].includes(
          approvalMode,
        )
      )
        throw new Error("invalid workspace approval mode");
      // How hard the agent thinks and whether it may search the web are part of how a run behaves, so they travel with it.
      const reasoningEffort = input.reasoningEffort || "medium";
      if (!["low", "medium", "high"].includes(reasoningEffort))
        throw new Error("invalid workspace reasoning effort");
      const webSearch = Boolean(input.webSearch) && networkMode === "enabled";
      const raw = resolve(String(input.root || ""));
      const root = realpathSync(raw);
      if (!statSync(root).isDirectory())
        throw new Error("workspace root must be a directory");
      return repository.saveWorkspace({
        ...input,
        root,
        permissionMode,
        networkMode,
        approvalMode,
        reasoningEffort,
        webSearch,
      });
    },
    startSession(input: any) {
      const run = requireRun(input.runId);
      if (run.kind !== "agent")
        throw new Error("agent session requires an agent run");
      // A conversation is one thread of work. Unless a caller says otherwise, a new session continues the thread the
      // previous run of this conversation left behind, so the agent remembers what was already said to it.
      const inherited =
        input.resumeId || input.fresh
          ? null
          : repository.lastSessionForConversation(
              run.conversationId,
              input.runtimeId,
            )?.resumeId || null;
      const created = repository.createSession({
        ...input,
        resumeId: input.resumeId || inherited,
        id: input.id || randomUUID(),
        status: "queued",
      });
      if (!created) throw new Error("agent session could not be created");
      appendEvent(run.id, "run.status", {
        status: "queued",
        sessionId: created.id,
      });
      return created;
    },
    /**
     * What was already said, for the case where the agent's own thread cannot be resumed. It is a summary, not a
     * transcript: enough for the agent to pick the work back up without pretending it remembers every word.
     */
    conversationDigestForRun(runId: string, limit = 12) {
      const run = repository.run(runId);
      if (!run) return "";
      const messages = repository.conversationMessages(
        run.conversationId,
        limit,
      );
      if (!messages.length) return "";
      const lines = messages.map(
        (message: any) =>
          `${message.role === "user" ? "User" : "You"}: ${String(message.content).replace(/\s+/g, " ").slice(0, 600)}`,
      );
      return `Earlier in this conversation (summarised, the original session could not be resumed):\n${lines.join("\n")}`;
    },
    session(id: string) {
      const value = repository.session(id);
      if (!value) throw new Error("agent session not found");
      return value;
    },
    /** Forgets a thread the runtime no longer has, so the next run in this conversation does not try to resume it again. */
    clearSessionResume(id: string) {
      this.session(id);
      repository.clearResumeId(id);
    },
    updateSession(id: string, extra: any = {}) {
      this.session(id);
      return repository.updateSession(id, extra);
    },
    transitionSession(id: string, to: string, extra: any = {}) {
      const current = this.session(id);
      if (current.status === to) return current;
      assertTransition(
        "agent session",
        current.status,
        to as any,
        canTransitionAgentSession as any,
      );
      const clearProcessId =
        ["interrupted", "orphaned"].includes(to) ||
        (to === "starting" && extra.processId === undefined);
      const updated = repository.transitionSession(id, to, {
        ...extra,
        clearProcessId,
      });
      const run = requireRun(current.runId);
      if (run.status !== to) transitionRun(run.id, to);
      return updated;
    },
    requestInput(sessionId: string, input: any) {
      const session = this.session(sessionId);
      const existing = repository.inputRequest(sessionId, input.requestId);
      if (existing) return existing;
      if (session.status === "running")
        this.transitionSession(sessionId, "waiting_for_input");
      const request = repository.createInput({ ...input, sessionId });
      appendEvent(session.runId, "input.requested", {
        requestId: request.requestId,
        prompt: request.prompt,
        kind: request.kind,
        metadata: request.metadata,
        sensitive: Boolean(request.sensitive),
      });
      return request;
    },
    async answerInput(sessionId: string, requestId: string, response: unknown) {
      const session = this.session(sessionId);
      const request = repository.inputRequest(sessionId, requestId);
      if (!request || request.status !== "pending")
        throw new Error("pending input request not found");
      const handler = inputHandlers.get(sessionId);
      if (request.sensitive && !handler)
        throw new Error("sensitive input requires a connected runtime");
      if (request.sensitive && handler) await handler(response, requestId);
      const answered = repository.answerInput(sessionId, requestId, response);
      if (handler && !request.sensitive) await handler(response, requestId);
      if (handler) repository.markInputDelivered(sessionId, requestId);
      if (session.status === "waiting_for_input")
        this.transitionSession(sessionId, "running");
      appendEvent(session.runId, "input.answered", {
        requestId,
        kind: request.kind,
        delivered: Boolean(handler),
      });
      return answered;
    },
    /** Every pending request across every session, so a blocked agent is visible from anywhere in the app. */
    waitingInputs(limit = 50) {
      return repository.waitingInputs(limit);
    },
    pendingInputs(sessionId: string) {
      this.session(sessionId);
      return repository.pendingInputs(sessionId);
    },
    cancelInput(
      sessionId: string,
      requestId: string,
      reason = "runtime_cancelled",
    ) {
      const session = this.session(sessionId);
      const cancelled = repository.cancelInput(sessionId, requestId);
      if (!cancelled) return false;
      appendEvent(session.runId, "input.cancelled", { requestId, reason });
      if (
        this.session(sessionId).status === "waiting_for_input" &&
        repository.pendingInputs(sessionId).length === 0
      )
        this.transitionSession(sessionId, "running");
      return true;
    },
    cancelPendingInputs(sessionId: string, reason = "runtime_disconnected") {
      let session = this.session(sessionId);
      const count = repository.cancelPendingInputs(sessionId);
      if (count && session.status === "waiting_for_input") {
        this.transitionSession(sessionId, "running");
        session = this.session(sessionId);
      }
      if (count)
        appendEvent(session.runId, "input.cancelled", { count, reason });
      return count;
    },
    attachRuntime(
      sessionId: string,
      handlers: {
        input?: (response: unknown, requestId: string) => void | Promise<void>;
        cancel?: () => void | Promise<void>;
      },
    ) {
      const session = this.session(sessionId);
      if (handlers.input) {
        inputHandlers.set(sessionId, handlers.input);
        for (const item of repository.answeredInputs(sessionId)) {
          Promise.resolve(handlers.input(item.response, item.requestId))
            .then(() => {
              repository.markInputDelivered(sessionId, item.requestId);
              if (this.session(sessionId).status === "waiting_for_input")
                this.transitionSession(sessionId, "running");
              appendEvent(session.runId, "input.answered", {
                requestId: item.requestId,
                delivered: true,
              });
            })
            .catch(() => undefined);
        }
      }
      if (handlers.cancel) cancelHandlers.set(sessionId, handlers.cancel);
      return () => {
        inputHandlers.delete(sessionId);
        cancelHandlers.delete(sessionId);
      };
    },
    attachRunCancellation(runId: string, handler: () => void | Promise<void>) {
      requireRun(runId);
      runCancelHandlers.set(runId, handler);
      return () => runCancelHandlers.delete(runId);
    },
    recover() {
      const recovered = [];
      for (const item of repository.recoverableSessions()) {
        const next = item.resumeId ? "interrupted" : "orphaned";
        repository.transitionSession(item.id, next, { clearProcessId: true });
        const cancelledInputs = repository.cancelPendingInputs(item.id);
        const recoveredSession = repository.session(item.id);
        if (!recoveredSession) continue;
        const run = repository.run(recoveredSession.runId);
        if (run && !isAgentSessionTerminal(run.status))
          repository.transitionRun(run.id, next);
        const event = repository.appendEvent(
          recoveredSession.runId,
          "run.status",
          { status: next, reason: "server_restart" },
        );
        emit(event);
        if (cancelledInputs)
          repository.appendEvent(recoveredSession.runId, "input.cancelled", {
            count: cancelledInputs,
            reason: "server_restart",
          });
        recovered.push(recoveredSession);
      }
      return recovered;
    },
  };
}
