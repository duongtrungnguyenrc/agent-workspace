import { fail } from "../../../cli/errors.mjs";
import {
  countExecutionCheckpoints,
  findExecution,
  insertExecution,
  insertExecutionTransition,
  listExecutionCheckpoints,
  listExecutionSessions,
  listExecutionTransitions,
  listNativeEvents,
  listPolicyViolations,
  saveExecutionCheckpoint,
  updateExecutionStage,
} from "../../persistence/execution-repository.mjs";
import { contextDeliveryEvidence } from "../context/context-delivery.mjs";
import { executionTransition, MANAGED_WORKFLOW_VERSION } from "../workflow/managed-workflow.mjs";

export function currentAgentExecution(db, ticket) {
  const approvalEvent = ticket.events.findLast(({ type }) => type === "ticket.approved");
  if (!ticket.user_reviewed || !approvalEvent) return null;
  return findExecution(db, ticket.id, approvalEvent.id);
}

export function openAgentExecution(db, ticket, { event, revision }) {
  const inserted = insertExecution(db, ticket.id, event, revision, "ready", MANAGED_WORKFLOW_VERSION);
  if (inserted) insertExecutionTransition(db, inserted.id, "opened", null, "ready", null);
  return currentAgentExecution(db, ticket);
}

export function advanceAgentExecution(db, execution, event, verificationEvent = null) {
  if (!execution) return;
  const stage = executionTransition(execution, event);
  if (stage === execution.stage && verificationEvent === execution.verification_event_id) return;
  updateExecutionStage(db, execution.id, stage, verificationEvent);
  insertExecutionTransition(db, execution.id, event, execution.stage, stage, verificationEvent);
}

export function checkpointAgentExecution(db, execution, assignment, snapshot) {
  return saveExecutionCheckpoint(db, execution, assignment.id, {
    fingerprint: snapshot.hash,
    candidate: snapshot.context.code.head,
    revisions: snapshot.context.knowledge.results.map(({ revision_id }) => revision_id),
  });
}

export function agentExecutionEvidence(db, ticket) {
  const execution = currentAgentExecution(db, ticket);
  if (!execution) fail("Ticket has no execution for the current approval");
  const event = ticket.events.find(
    ({ id, type }) => id === execution.verification_event_id && type === "ticket.verification_recorded",
  );
  const verification = event ? { id: event.id, commit: event.payload.commit, passed: event.payload.passed } : null;
  const history = listExecutionTransitions(db, execution.id, 101);
  const violations = listPolicyViolations(db, execution.id, 101);
  const sessions = listExecutionSessions(db, execution.id, 101);
  const nativeEvents = listNativeEvents(db, execution.id, 101);
  return {
    execution,
    verification,
    checkpoints: listExecutionCheckpoints(db, execution.id, 100),
    total_checkpoints: countExecutionCheckpoints(db, execution.id),
    transitions: history.slice(0, 100).reverse(),
    transitions_truncated: history.length > 100,
    policy_violations: violations.slice(0, 100).reverse(),
    policy_violations_truncated: violations.length > 100,
    sessions: sessions.slice(0, 100).reverse(),
    sessions_truncated: sessions.length > 100,
    native_events: nativeEvents.slice(0, 100).reverse(),
    native_events_truncated: nativeEvents.length > 100,
    ...contextDeliveryEvidence(db, execution.id),
  };
}
