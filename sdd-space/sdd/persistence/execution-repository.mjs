export function insertRuntimeIntake(db, id, context) {
  db.prepare("INSERT INTO runtime_intakes (id, pending_context) VALUES (?, ?)").run(id, JSON.stringify(context));
}

export function findRuntimeIntake(db, id) {
  return db.prepare("SELECT * FROM runtime_intakes WHERE id = ?").get(id);
}

export function confirmRuntimeIntake(db, id, ticket) {
  db.prepare("UPDATE runtime_intakes SET confirmed_ticket_id = ?, confirmed_type = ? WHERE id = ?").run(
    ticket.id,
    ticket.type,
    id,
  );
}

export function findExecution(db, ticketId, approvalEventId) {
  return (
    db
      .prepare("SELECT * FROM ticket_executions WHERE ticket_id = ? AND approval_event_id = ?")
      .get(ticketId, approvalEventId) ?? null
  );
}

export function insertExecution(db, ticketId, approvalEventId, revisionId, stage, workflowVersion) {
  return db
    .prepare(
      `
    INSERT INTO ticket_executions (ticket_id, approval_event_id, revision_id, stage, workflow_version)
    VALUES (?, ?, ?, ?, ?) ON CONFLICT(ticket_id, approval_event_id) DO NOTHING
    RETURNING id
  `,
    )
    .get(ticketId, approvalEventId, revisionId, stage, workflowVersion);
}

export function updateExecutionStage(db, id, stage, verificationEvent) {
  db.prepare("UPDATE ticket_executions SET stage = ?, verification_event_id = ? WHERE id = ?").run(
    stage,
    verificationEvent,
    id,
  );
}

export function insertExecutionTransition(db, id, action, from, to, verificationEvent) {
  db.prepare(
    `
    INSERT INTO ticket_execution_transitions (execution_id, action, from_stage, to_stage, verification_event_id)
    VALUES (?, ?, ?, ?, ?)
  `,
  ).run(id, action, from, to, verificationEvent);
}

export function saveExecutionCheckpoint(db, execution, assignmentId, { fingerprint, candidate, revisions }) {
  db.prepare(
    `
    INSERT INTO ticket_execution_checkpoints
      (execution_id, assignment_id, stage, fingerprint, candidate, knowledge_revisions)
    VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(execution_id, assignment_id, stage, fingerprint) DO NOTHING
  `,
  ).run(execution.id, assignmentId, execution.stage, fingerprint, candidate, JSON.stringify(revisions));
  return findExecutionCheckpoint(db, execution, assignmentId, fingerprint);
}

export function findExecutionCheckpoint(db, execution, assignmentId, fingerprint) {
  return db
    .prepare(
      `
    SELECT id, candidate FROM ticket_execution_checkpoints
    WHERE execution_id = ? AND assignment_id = ? AND stage = ? AND fingerprint = ?
  `,
    )
    .get(execution.id, assignmentId, execution.stage, fingerprint);
}

export function listExecutionCheckpoints(db, executionId, limit) {
  return db
    .prepare(
      `
    SELECT checkpoint.id, assignment.role, checkpoint.stage, checkpoint.candidate, checkpoint.knowledge_revisions
    FROM ticket_execution_checkpoints checkpoint
    JOIN ticket_agent_assignments assignment ON assignment.id = checkpoint.assignment_id
    WHERE checkpoint.execution_id = ? ORDER BY checkpoint.id DESC LIMIT ?
  `,
    )
    .all(executionId, limit)
    .map((row) => ({ ...row, knowledge_revisions: JSON.parse(row.knowledge_revisions) }));
}

export function countExecutionCheckpoints(db, executionId) {
  return db
    .prepare("SELECT COUNT(*) AS total FROM ticket_execution_checkpoints WHERE execution_id = ?")
    .get(executionId).total;
}

export function listExecutionTransitions(db, executionId, limit) {
  return db
    .prepare(
      `
    SELECT id, action, from_stage, to_stage, verification_event_id, created_at
    FROM ticket_execution_transitions WHERE execution_id = ? ORDER BY id DESC LIMIT ?
  `,
    )
    .all(executionId, limit);
}

export function insertPolicyViolation(db, execution, assignmentId, action, reason) {
  db.prepare(
    `INSERT INTO ticket_execution_policy_violations (execution_id, assignment_id, action, stage, reason)
     VALUES (?, ?, ?, ?, ?)`,
  ).run(execution.id, assignmentId, action, execution.stage, reason);
}

export function listPolicyViolations(db, executionId, limit) {
  return db
    .prepare(
      `SELECT assignment_id, action, stage, reason, created_at
     FROM ticket_execution_policy_violations WHERE execution_id = ? ORDER BY id DESC LIMIT ?`,
    )
    .all(executionId, limit);
}

export function insertContextDelivery(db, checkpointId, { requested, budget, bytes, revisions, omissions }) {
  db.prepare(
    `
    INSERT INTO ticket_context_deliveries
      (checkpoint_id, requested_max_bytes, effective_max_bytes, response_bytes, knowledge_revisions, omissions)
    VALUES (?, ?, ?, ?, ?, ?)
  `,
  ).run(checkpointId, requested, budget, bytes, JSON.stringify(revisions), JSON.stringify(omissions));
}

export function listContextDeliveries(db, executionId, limit) {
  return db
    .prepare(
      `
    SELECT delivery.* FROM ticket_context_deliveries delivery
    JOIN ticket_execution_checkpoints checkpoint ON checkpoint.id = delivery.checkpoint_id
    WHERE checkpoint.execution_id = ? ORDER BY delivery.id DESC LIMIT ?
  `,
    )
    .all(executionId, limit)
    .map((row) => ({
      ...row,
      knowledge_revisions: JSON.parse(row.knowledge_revisions),
      omissions: JSON.parse(row.omissions),
    }));
}

export function insertSkillDelivery(db, { execution_id, assignment_id, name, revision }, bytes) {
  db.prepare(
    `INSERT INTO ticket_skill_deliveries (execution_id, assignment_id, name, revision, response_bytes)
     VALUES (?, ?, ?, ?, ?)`,
  ).run(execution_id, assignment_id, name, revision, bytes);
}

export function listSkillDeliveries(db, executionId, limit) {
  return db
    .prepare(
      `SELECT id, assignment_id, name, revision, response_bytes, created_at
       FROM ticket_skill_deliveries WHERE execution_id = ? ORDER BY id DESC LIMIT ?`,
    )
    .all(executionId, limit);
}

export function insertSourceDelivery(
  db,
  executionId,
  { assignment_id, code, omissions = [] },
  revision,
  budget,
  bytes,
) {
  db.prepare(
    `INSERT INTO ticket_source_deliveries
       (execution_id, assignment_id, path, head, revision, max_bytes, response_bytes, omissions)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(executionId, assignment_id, code.path, code.head, revision, budget, bytes, JSON.stringify(omissions));
}

export function listSourceDeliveries(db, executionId, limit) {
  return db
    .prepare(
      `SELECT id, assignment_id, path, head, revision, max_bytes, response_bytes, omissions, created_at
       FROM ticket_source_deliveries WHERE execution_id = ? ORDER BY id DESC LIMIT ?`,
    )
    .all(executionId, limit)
    .map((row) => ({ ...row, omissions: JSON.parse(row.omissions) }));
}

export function insertKnowledgeDelivery(
  db,
  executionId,
  { assignment_id, heads, cursor, results = heads, truncated = Boolean(cursor) },
  budget,
  bytes,
) {
  db.prepare(
    `INSERT INTO ticket_knowledge_deliveries
       (execution_id, assignment_id, revision_ids, max_bytes, response_bytes, truncated)
     VALUES (?, ?, ?, ?, ?, ?)`,
  ).run(
    executionId,
    assignment_id,
    JSON.stringify(results.map(({ revision_id }) => revision_id)),
    budget,
    bytes,
    Number(truncated),
  );
}

export function listKnowledgeDeliveries(db, executionId, limit) {
  return db
    .prepare(
      `SELECT id, assignment_id, revision_ids, max_bytes, response_bytes, truncated, created_at
       FROM ticket_knowledge_deliveries WHERE execution_id = ? ORDER BY id DESC LIMIT ?`,
    )
    .all(executionId, limit)
    .map((row) => ({ ...row, revision_ids: JSON.parse(row.revision_ids), truncated: Boolean(row.truncated) }));
}
export function saveExecutionSession(db, executionId, assignmentId, checkpointId, { harness, hash, event }) {
  db.prepare(
    `
    INSERT INTO ticket_execution_sessions
      (execution_id, assignment_id, checkpoint_id, harness, session_hash, first_event, last_event)
    VALUES (?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(execution_id, assignment_id, harness, session_hash) DO UPDATE SET
      checkpoint_id = excluded.checkpoint_id,
      last_event = excluded.last_event,
      last_seen_at = excluded.last_seen_at
  `,
  ).run(executionId, assignmentId, checkpointId, harness, hash, event, event);
}

export function listExecutionSessions(db, executionId, limit) {
  return db
    .prepare(
      `
    SELECT id, assignment_id, checkpoint_id, harness, first_event, last_event, last_seen_at
    FROM ticket_execution_sessions WHERE execution_id = ? ORDER BY last_seen_at DESC, id DESC LIMIT ?
  `,
    )
    .all(executionId, limit);
}

export function findExecutionSession(db, executionId, assignmentId, { harness, hash }) {
  return db
    .prepare(
      `
    SELECT id, checkpoint_id, last_event FROM ticket_execution_sessions
    WHERE execution_id = ? AND assignment_id = ? AND harness = ? AND session_hash = ?
  `,
    )
    .get(executionId, assignmentId, harness, hash);
}

export function insertNativeEvent(db, sessionId, { event, action, subject }) {
  db.prepare(
    `
    INSERT INTO ticket_execution_native_events (session_id, event, action, subject) VALUES (?, ?, ?, ?)
  `,
  ).run(sessionId, event, action, subject);
  db.prepare(
    `
    UPDATE ticket_execution_sessions SET last_event = ?, last_seen_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
    WHERE id = ?
  `,
  ).run(event, sessionId);
}

export function listNativeEvents(db, executionId, limit) {
  return db
    .prepare(
      `
    SELECT e.id, e.session_id, s.harness, e.event, e.action, e.subject, e.created_at
    FROM ticket_execution_native_events e JOIN ticket_execution_sessions s ON s.id = e.session_id
    WHERE s.execution_id = ? ORDER BY e.id DESC LIMIT ?
  `,
    )
    .all(executionId, limit);
}
