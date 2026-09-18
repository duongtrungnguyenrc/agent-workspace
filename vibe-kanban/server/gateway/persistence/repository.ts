import { randomUUID } from "node:crypto";
import { redactSensitiveValue } from "../security.ts";

const json = (value: string | null) => JSON.parse(value || "{}");
const now = () => new Date().toISOString();
const MAX_CONTEXT_SNAPSHOT_BYTES = 65_536;

function encodeResponse(value: unknown) {
  return typeof value === "string"
    ? value
    : JSON.stringify(redactSensitiveValue(value ?? {}));
}

function decodeResponse(value: string | null) {
  if (value === null) return null;
  try {
    return JSON.parse(value);
  } catch {
    return value;
  }
}

function boundedJson(value: unknown, label: string) {
  const safe = redactSensitiveValue(value ?? {});
  const serialized = JSON.stringify(safe);
  if (Buffer.byteLength(serialized) > MAX_CONTEXT_SNAPSHOT_BYTES)
    throw new Error(`${label} must not exceed 64 KiB`);
  return serialized;
}

export function createGatewayRepository(db: any) {
  const conversation = (id: string) => {
    const row = db
      .prepare(
        "SELECT id,title,ticket_id AS ticketId,archived,created_at AS createdAt,updated_at AS updatedAt FROM gateway_conversations WHERE id=?",
      )
      .get(id) as any;
    return row ? { ...row, archived: Boolean(row.archived) } : null;
  };
  const run = (id: string) => {
    const row = db
      .prepare("SELECT * FROM gateway_runs WHERE id=?")
      .get(id) as any;
    return row
      ? {
          id: row.id,
          conversationId: row.conversation_id,
          ticketId: row.ticket_id,
          kind: row.kind,
          status: row.status,
          idempotencyKey: row.idempotency_key,
          providerId: row.provider_id,
          modelId: row.model_id,
          routeId: row.route_id,
          runtimeId: row.runtime_id,
          contextSnapshot: json(row.context_snapshot),
          retryOf: row.retry_of,
          cancelRequestedAt: row.cancel_requested_at,
          createdAt: row.created_at,
          updatedAt: row.updated_at,
          completedAt: row.completed_at,
        }
      : null;
  };
  const session = (id: string) => {
    const row = db
      .prepare("SELECT * FROM gateway_agent_sessions WHERE id=?")
      .get(id) as any;
    return row
      ? {
          id: row.id,
          runId: row.run_id,
          runtimeId: row.runtime_id,
          workspaceId: row.workspace_id,
          status: row.status,
          resumeId: row.resume_id,
          processId: row.process_id,
          startedAt: row.started_at,
          lastSeenAt: row.last_seen_at,
          completedAt: row.completed_at,
        }
      : null;
  };
  return {
    conversation,
    createConversation(input: any) {
      const id = input.id || randomUUID();
      const at = now();
      db.prepare(
        "INSERT INTO gateway_conversations(id,title,ticket_id,created_at,updated_at) VALUES (?,?,?,?,?)",
      ).run(
        id,
        input.title || "New conversation",
        input.ticketId || null,
        at,
        at,
      );
      return conversation(id);
    },
    // agentRuns separates a conversation someone is having from one the workspace opened to ask a model something.
    listConversations() {
      return db
        .prepare(
          `SELECT c.id,c.title,c.ticket_id AS ticketId,c.archived,c.created_at AS createdAt,c.updated_at AS updatedAt,
        (SELECT COUNT(*) FROM gateway_runs r WHERE r.conversation_id = c.id AND r.kind = 'agent') AS agentRuns
      FROM gateway_conversations c ORDER BY c.updated_at DESC`,
        )
        .all()
        .map((row: any) => ({
          ...row,
          archived: Boolean(row.archived),
          agentRuns: Number(row.agentRuns || 0),
        }));
    },
    updateConversation(id: string, input: any) {
      const current = conversation(id);
      if (!current) throw new Error("conversation not found");
      db.prepare(
        "UPDATE gateway_conversations SET title=?,ticket_id=?,archived=?,updated_at=? WHERE id=?",
      ).run(
        input.title ?? current.title,
        input.ticketId === undefined ? current.ticketId : input.ticketId,
        input.archived === undefined
          ? current.archived
          : input.archived
            ? 1
            : 0,
        now(),
        id,
      );
      return conversation(id);
    },
    appendMessage(input: any) {
      const id = input.id || randomUUID();
      const at = now();
      db.exec("BEGIN IMMEDIATE");
      try {
        const sequence = Number(
          (
            db
              .prepare(
                "SELECT COALESCE(MAX(sequence),0)+1 AS sequence FROM gateway_messages WHERE conversation_id=?",
              )
              .get(input.conversationId) as any
          ).sequence,
        );
        const content = String(redactSensitiveValue(input.content)).slice(
          0,
          262_144,
        );
        db.prepare(
          "INSERT INTO gateway_messages(id,conversation_id,run_id,sequence,role,content,metadata,created_at) VALUES (?,?,?,?,?,?,?,?)",
        ).run(
          id,
          input.conversationId,
          input.runId || null,
          sequence,
          input.role,
          content,
          JSON.stringify(redactSensitiveValue(input.metadata || {})),
          at,
        );
        db.prepare(
          "UPDATE gateway_conversations SET updated_at=? WHERE id=?",
        ).run(at, input.conversationId);
        db.exec("COMMIT");
        return {
          id,
          conversationId: input.conversationId,
          runId: input.runId || null,
          sequence,
          role: input.role,
          content,
          metadata: redactSensitiveValue(input.metadata || {}),
          createdAt: at,
        };
      } catch (error) {
        try {
          db.exec("ROLLBACK");
        } catch {}
        throw error;
      }
    },
    messages(conversationId: string, after = 0, limit = 200) {
      return db
        .prepare(
          "SELECT id,conversation_id AS conversationId,run_id AS runId,sequence,role,content,metadata,created_at AS createdAt FROM gateway_messages WHERE conversation_id=? AND sequence>? ORDER BY sequence LIMIT ?",
        )
        .all(conversationId, after, Math.min(Math.max(limit, 1), 500))
        .map((row: any) => ({ ...row, metadata: json(row.metadata) }));
    },
    run,
    listRuns(conversationId: string) {
      return db
        .prepare(
          "SELECT id FROM gateway_runs WHERE conversation_id=? ORDER BY created_at",
        )
        .all(conversationId)
        .map((row: any) => run(row.id));
    },
    findRunByKey(key: string) {
      const row = db
        .prepare("SELECT id FROM gateway_runs WHERE idempotency_key=?")
        .get(key) as any;
      return row ? run(row.id) : null;
    },
    createRun(input: any) {
      const id = input.id || randomUUID();
      const at = now();
      db.prepare(
        "INSERT INTO gateway_runs(id,conversation_id,ticket_id,kind,status,idempotency_key,provider_id,model_id,route_id,runtime_id,context_snapshot,retry_of,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
      ).run(
        id,
        input.conversationId,
        input.ticketId || null,
        input.kind,
        input.status || "queued",
        input.idempotencyKey || null,
        input.providerId || null,
        input.modelId || null,
        input.routeId || null,
        input.runtimeId || null,
        boundedJson(input.contextSnapshot, "context snapshot"),
        input.retryOf || null,
        at,
        at,
      );
      if (input.ticketId)
        db.prepare(
          "INSERT INTO ticket_events(ticket_id,type,actor,payload,created_at) VALUES (?,?,?,?,?)",
        ).run(
          input.ticketId,
          "gateway.run_linked",
          "agent",
          JSON.stringify({
            run_id: id,
            conversation_id: input.conversationId,
            kind: input.kind,
          }),
          at,
        );
      return run(id);
    },
    updateRunTarget(id: string, input: any) {
      db.prepare(
        "UPDATE gateway_runs SET provider_id=COALESCE(?,provider_id),model_id=COALESCE(?,model_id),route_id=COALESCE(?,route_id),runtime_id=COALESCE(?,runtime_id),updated_at=? WHERE id=?",
      ).run(
        input.providerId || null,
        input.modelId || null,
        input.routeId || null,
        input.runtimeId || null,
        now(),
        id,
      );
      return run(id);
    },
    updateRunContext(id: string, contextSnapshot: any) {
      db.prepare(
        "UPDATE gateway_runs SET context_snapshot=?,updated_at=? WHERE id=?",
      ).run(boundedJson(contextSnapshot, "context snapshot"), now(), id);
      return run(id);
    },
    transitionRun(id: string, status: string) {
      const at = now();
      db.prepare(
        "UPDATE gateway_runs SET status=?,updated_at=?,completed_at=CASE WHEN ? IN ('completed','failed','cancelled','orphaned') THEN ? ELSE completed_at END WHERE id=?",
      ).run(status, at, status, at, id);
      return run(id);
    },
    requestCancel(id: string) {
      const at = now();
      db.prepare(
        "UPDATE gateway_runs SET cancel_requested_at=?,updated_at=? WHERE id=?",
      ).run(at, at, id);
      return run(id);
    },
    appendEvent(
      runId: string,
      type: string,
      payload: unknown,
      retention = 1000,
    ) {
      const at = now();
      db.exec("BEGIN IMMEDIATE");
      try {
        const sequence = Number(
          (
            db
              .prepare(
                "SELECT COALESCE(MAX(sequence),0)+1 AS sequence FROM gateway_run_events WHERE run_id=?",
              )
              .get(runId) as any
          ).sequence,
        );
        let safe = redactSensitiveValue(payload || {});
        if (Buffer.byteLength(JSON.stringify(safe)) > 65_536)
          safe = { truncated: true, summary: "event payload exceeded 64 KiB" };
        db.prepare(
          "INSERT INTO gateway_run_events(run_id,sequence,type,payload,created_at) VALUES (?,?,?,?,?)",
        ).run(runId, sequence, type, JSON.stringify(safe), at);
        db.prepare(
          "DELETE FROM gateway_run_events WHERE run_id=? AND id NOT IN (SELECT id FROM gateway_run_events WHERE run_id=? ORDER BY sequence DESC LIMIT ?)",
        ).run(runId, runId, retention);
        db.exec("COMMIT");
        return { runId, sequence, type, payload: safe, createdAt: at };
      } catch (error) {
        try {
          db.exec("ROLLBACK");
        } catch {}
        throw error;
      }
    },
    events(runId: string, after = 0, limit = 500) {
      return db
        .prepare(
          "SELECT run_id AS runId,sequence,type,payload,created_at AS createdAt FROM gateway_run_events WHERE run_id=? AND sequence>? ORDER BY sequence LIMIT ?",
        )
        .all(runId, after, Math.min(Math.max(limit, 1), 1000))
        .map((row: any) => ({ ...row, payload: json(row.payload) }));
    },
    workspace(id: string) {
      const row = db
        .prepare(
          "SELECT id,root,permission_mode AS permissionMode,network_mode AS networkMode,approval_mode AS approvalMode,reasoning_effort AS reasoningEffort,web_search AS webSearch,created_at AS createdAt FROM gateway_workspaces WHERE id=?",
        )
        .get(id) as any;
      return row ? { ...row, webSearch: Boolean(row.webSearch) } : null;
    },
    saveWorkspace(input: any) {
      const id = input.id || randomUUID();
      db.prepare(
        "INSERT INTO gateway_workspaces(id,root,permission_mode,network_mode,approval_mode,reasoning_effort,web_search,created_at) VALUES (?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET root=excluded.root,permission_mode=excluded.permission_mode,network_mode=excluded.network_mode,approval_mode=excluded.approval_mode,reasoning_effort=excluded.reasoning_effort,web_search=excluded.web_search",
      ).run(
        id,
        input.root,
        input.permissionMode,
        input.networkMode,
        input.approvalMode,
        input.reasoningEffort,
        input.webSearch ? 1 : 0,
        now(),
      );
      return this.workspace(id);
    },
    session,
    sessionForRun(runId: string) {
      const row = db
        .prepare("SELECT id FROM gateway_agent_sessions WHERE run_id=?")
        .get(runId) as any;
      return row ? session(row.id) : null;
    },
    // The thread an earlier run of this conversation left behind, so the next message continues it instead of starting over.
    lastSessionForConversation(conversationId: string, runtimeId: string) {
      const row = db
        .prepare(
          "SELECT s.id, s.resume_id AS resumeId, s.workspace_id AS workspaceId FROM gateway_agent_sessions s JOIN gateway_runs r ON r.id=s.run_id WHERE r.conversation_id=? AND s.runtime_id=? AND s.resume_id IS NOT NULL AND s.resume_id <> '' ORDER BY s.last_seen_at DESC LIMIT 1",
        )
        .get(conversationId, runtimeId) as any;
      return row || null;
    },
    conversationMessages(conversationId: string, limit = 12) {
      return db
        .prepare(
          "SELECT role,content,created_at AS createdAt FROM (SELECT role,content,created_at,sequence FROM gateway_messages WHERE conversation_id=? AND role IN ('user','assistant') ORDER BY sequence DESC LIMIT ?) ORDER BY sequence",
        )
        .all(conversationId, limit) as any[];
    },
    createSession(input: any) {
      const id = input.id || randomUUID();
      const at = now();
      db.prepare(
        "INSERT INTO gateway_agent_sessions(id,run_id,runtime_id,workspace_id,status,resume_id,process_id,started_at,last_seen_at) VALUES (?,?,?,?,?,?,?,?,?)",
      ).run(
        id,
        input.runId,
        input.runtimeId,
        input.workspaceId,
        input.status || "queued",
        input.resumeId || null,
        input.processId || null,
        input.startedAt || null,
        at,
      );
      return session(id);
    },
    transitionSession(id: string, status: string, extra: any = {}) {
      const at = now();
      db.prepare(
        "UPDATE gateway_agent_sessions SET status=?,resume_id=COALESCE(?,resume_id),process_id=CASE WHEN ? THEN NULL ELSE COALESCE(?,process_id) END,last_seen_at=?,started_at=COALESCE(started_at,?),completed_at=CASE WHEN ? IN ('completed','failed','cancelled','orphaned') THEN ? ELSE completed_at END WHERE id=?",
      ).run(
        status,
        extra.resumeId || null,
        extra.clearProcessId ? 1 : 0,
        extra.processId ?? null,
        at,
        status === "running" ? at : null,
        status,
        at,
        id,
      );
      return session(id);
    },
    updateSession(id: string, extra: any = {}) {
      db.prepare(
        "UPDATE gateway_agent_sessions SET resume_id=COALESCE(?,resume_id),process_id=CASE WHEN ? THEN NULL ELSE COALESCE(?,process_id) END,last_seen_at=? WHERE id=?",
      ).run(
        extra.resumeId || null,
        extra.clearProcessId ? 1 : 0,
        extra.processId ?? null,
        now(),
        id,
      );
      return session(id);
    },
    createInput(input: any) {
      const id = input.id || randomUUID();
      const at = now();
      db.prepare(
        "INSERT INTO gateway_inputs(id,session_id,request_id,prompt,request_kind,metadata,sensitive,created_at) VALUES (?,?,?,?,?,?,?,?) ON CONFLICT(session_id,request_id) DO NOTHING",
      ).run(
        id,
        input.sessionId,
        input.requestId,
        String(redactSensitiveValue(input.prompt)),
        input.kind || "text",
        boundedJson(input.metadata || {}, "input metadata"),
        input.sensitive ? 1 : 0,
        at,
      );
      const row = db
        .prepare(
          "SELECT id,session_id AS sessionId,request_id AS requestId,prompt,request_kind AS kind,metadata,sensitive,status,created_at AS createdAt,answered_at AS answeredAt FROM gateway_inputs WHERE session_id=? AND request_id=?",
        )
        .get(input.sessionId, input.requestId) as any;
      return row ? { ...row, metadata: json(row.metadata) } : row;
    },
    inputRequest(sessionId: string, requestId: string) {
      const row = db
        .prepare(
          "SELECT id,session_id AS sessionId,request_id AS requestId,prompt,request_kind AS kind,metadata,sensitive,status,response,created_at AS createdAt,answered_at AS answeredAt FROM gateway_inputs WHERE session_id=? AND request_id=?",
        )
        .get(sessionId, requestId) as any;
      return row
        ? {
            ...row,
            metadata: json(row.metadata),
            response: decodeResponse(row.response),
          }
        : null;
    },
    answerInput(sessionId: string, requestId: string, response: unknown) {
      const at = now();
      const request = db
        .prepare(
          "SELECT sensitive FROM gateway_inputs WHERE session_id=? AND request_id=? AND status='pending'",
        )
        .get(sessionId, requestId) as any;
      if (!request) throw new Error("pending input request not found");
      const status = request.sensitive ? "delivered" : "answered";
      const stored = request.sensitive
        ? "[REDACTED]"
        : encodeResponse(response).slice(0, 262_144);
      db.prepare(
        "UPDATE gateway_inputs SET status=?,response=?,answered_at=? WHERE session_id=? AND request_id=? AND status='pending'",
      ).run(status, stored, at, sessionId, requestId);
      return { sessionId, requestId, status, answeredAt: at };
    },
    pendingInputs(sessionId: string) {
      return db
        .prepare(
          "SELECT id,session_id AS sessionId,request_id AS requestId,prompt,request_kind AS kind,metadata,sensitive,status,created_at AS createdAt FROM gateway_inputs WHERE session_id=? AND status='pending' ORDER BY created_at",
        )
        .all(sessionId)
        .map((row: any) => ({ ...row, metadata: json(row.metadata) }));
    },
    // Everything an agent is blocked on, wherever it is: the console shows one conversation, the app has to signal all of them.
    waitingInputs(limit = 50) {
      return db
        .prepare(
          `SELECT i.id,i.session_id AS sessionId,i.request_id AS requestId,i.prompt,i.request_kind AS kind,i.metadata,i.sensitive,i.created_at AS createdAt,
        s.runtime_id AS runtimeId,s.status AS sessionStatus,r.id AS runId,r.conversation_id AS conversationId,c.title AS conversationTitle,COALESCE(r.ticket_id,c.ticket_id) AS ticketId
      FROM gateway_inputs i
      JOIN gateway_agent_sessions s ON s.id=i.session_id
      JOIN gateway_runs r ON r.id=s.run_id
      JOIN gateway_conversations c ON c.id=r.conversation_id
      WHERE i.status='pending' ORDER BY i.created_at LIMIT ?`,
        )
        .all(limit)
        .map((row: any) => ({
          ...row,
          metadata: json(row.metadata),
          sensitive: Boolean(row.sensitive),
        }));
    },
    answeredInputs(sessionId: string) {
      return db
        .prepare(
          "SELECT id,session_id AS sessionId,request_id AS requestId,response,status,answered_at AS answeredAt FROM gateway_inputs WHERE session_id=? AND status='answered' ORDER BY answered_at",
        )
        .all(sessionId)
        .map((row: any) => ({
          ...row,
          response: decodeResponse(row.response),
        }));
    },
    clearResumeId(id: string) {
      db.prepare(
        "UPDATE gateway_agent_sessions SET resume_id=NULL WHERE id=?",
      ).run(id);
    },
    markInputDelivered(sessionId: string, requestId: string) {
      db.prepare(
        "UPDATE gateway_inputs SET status='delivered' WHERE session_id=? AND request_id=? AND status='answered'",
      ).run(sessionId, requestId);
    },
    cancelInput(sessionId: string, requestId: string) {
      const at = now();
      const result = db
        .prepare(
          "UPDATE gateway_inputs SET status='cancelled',answered_at=? WHERE session_id=? AND request_id=? AND status='pending'",
        )
        .run(at, sessionId, requestId);
      return Number(result.changes || 0);
    },
    cancelPendingInputs(sessionId: string) {
      const at = now();
      const result = db
        .prepare(
          "UPDATE gateway_inputs SET status='cancelled',answered_at=? WHERE session_id=? AND status='pending'",
        )
        .run(at, sessionId);
      return Number(result.changes || 0);
    },
    saveUsage(runId: string, input: any) {
      const at = now();
      const total = Number(
        input.totalTokens ??
          Number(input.inputTokens || 0) + Number(input.outputTokens || 0),
      );
      db.prepare(
        "INSERT INTO gateway_usage(run_id,input_tokens,cached_input_tokens,output_tokens,total_tokens,estimated_cost_usd,latency_ms,final,updated_at) VALUES (?,?,?,?,?,?,?,?,?) ON CONFLICT(run_id) DO UPDATE SET input_tokens=excluded.input_tokens,cached_input_tokens=excluded.cached_input_tokens,output_tokens=excluded.output_tokens,total_tokens=excluded.total_tokens,estimated_cost_usd=excluded.estimated_cost_usd,latency_ms=excluded.latency_ms,final=excluded.final,updated_at=excluded.updated_at",
      ).run(
        runId,
        input.inputTokens || 0,
        input.cachedInputTokens || 0,
        input.outputTokens || 0,
        total,
        input.estimatedCostUsd ?? null,
        input.latencyMs ?? null,
        input.final ? 1 : 0,
        at,
      );
      return db
        .prepare(
          "SELECT run_id AS runId,input_tokens AS inputTokens,cached_input_tokens AS cachedInputTokens,output_tokens AS outputTokens,total_tokens AS totalTokens,estimated_cost_usd AS estimatedCostUsd,latency_ms AS latencyMs,final,updated_at AS updatedAt FROM gateway_usage WHERE run_id=?",
        )
        .get(runId);
    },
    usage(runId: string) {
      const row = db
        .prepare(
          "SELECT run_id AS runId,input_tokens AS inputTokens,cached_input_tokens AS cachedInputTokens,output_tokens AS outputTokens,total_tokens AS totalTokens,estimated_cost_usd AS estimatedCostUsd,latency_ms AS latencyMs,final,updated_at AS updatedAt FROM gateway_usage WHERE run_id=?",
        )
        .get(runId) as any;
      return row ? { ...row, final: Boolean(row.final) } : null;
    },
    saveTool(input: any) {
      const at = now();
      db.prepare(
        "INSERT INTO gateway_tool_activity(id,run_id,name,status,summary,started_at,completed_at,updated_at) VALUES (?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET status=excluded.status,summary=excluded.summary,started_at=COALESCE(gateway_tool_activity.started_at,excluded.started_at),completed_at=excluded.completed_at,updated_at=excluded.updated_at",
      ).run(
        input.id,
        input.runId,
        input.name,
        input.status,
        String(redactSensitiveValue(input.summary || "")).slice(0, 8192),
        input.startedAt || null,
        input.completedAt || null,
        at,
      );
      return db
        .prepare(
          "SELECT id,run_id AS runId,name,status,summary,started_at AS startedAt,completed_at AS completedAt,updated_at AS updatedAt FROM gateway_tool_activity WHERE id=?",
        )
        .get(input.id);
    },
    tools(runId: string) {
      return db
        .prepare(
          "SELECT id,run_id AS runId,name,status,summary,started_at AS startedAt,completed_at AS completedAt,updated_at AS updatedAt FROM gateway_tool_activity WHERE run_id=? ORDER BY updated_at",
        )
        .all(runId);
    },
    recoverableSessions() {
      return db
        .prepare(
          "SELECT id,resume_id AS resumeId,status FROM gateway_agent_sessions WHERE status IN ('starting','running','waiting_for_input','stopping')",
        )
        .all();
    },
  };
}
