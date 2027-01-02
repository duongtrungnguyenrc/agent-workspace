import { advanceAgentExecution, currentAgentExecution } from "../execution/agent-execution.mjs";
import { execFileSync } from "node:child_process";
import { resolve } from "node:path";
import { deliveryReport, tddReport, workflowPullRequest } from "../../contracts/workflow-artifacts.ts";
import { fail } from "../../../cli/errors.mjs";
import { currentGraph } from "../../../tickets/application/context/current-graph.ts";
import {
  currentVerification,
  refreshHierarchy,
  requireVerifiedScope,
  ticketWithGuidance,
} from "../../../tickets/application/ticket-service.mjs";
import { appendTicketEvent } from "../../../tickets/persistence/ticket-history.ts";
import { loadWorkspaceConfig } from "../../../workspace/engine-config.ts";
import { workspaceRoot } from "../../../workspace/paths.mjs";
import { readTicketWorktreeCandidate, removeTicketGitWorktree } from "../../filesystem/git-delivery.ts";
import { writeTransaction } from "../../persistence/transaction.ts";
import {
  requireCurrentExternalContracts,
  requireFeatureTaskRevisions,
} from "../../../tickets/application/managed-ticket-plan.mjs";
import {
  appendWorkflowArtifact,
  currentWorkflowArtifact,
  getWorkflowRun,
  recordWorkflowTrace,
  returnDeliveryToTdd,
  transitionWorkflowRun,
} from "../../persistence/workflow-run-repository.ts";

function deliveryContext(db, input) {
  const run = getWorkflowRun(db, input.run_id);
  if (!run?.ticket_id || run.phase !== "deliver") fail("The workflow is not in Deliver");
  if (run.revision !== input.expected_revision) fail("Workflow run revision is stale");
  const { config, config_revision } = loadWorkspaceConfig(workspaceRoot);
  if (run.workspace_config_revision !== config_revision) fail("Workspace configuration changed. Refresh scope.");
  const artifact = currentWorkflowArtifact(db, run);
  if (artifact?.kind !== "tdd_report") fail("Deliver requires a verified TDD report");
  const candidate = tddReport.parse(artifact.payload);
  const specId = artifact.source_refs.find((ref) => ref.startsWith("artifact:"))?.slice("artifact:".length);
  const spec = specId ? currentWorkflowArtifact(db, { ...run, current_artifact_id: specId }) : undefined;
  if (candidate.feature) {
    if (spec?.kind !== "spec_artifact") fail("Deliver requires the approved feature task artifact");
    requireFeatureTaskRevisions(db, spec.payload);
  }
  const ticket = ticketWithGuidance(db, run.ticket_id);
  const verification = currentVerification(ticket);
  if (
    verification?.id !== candidate.verification_event_id ||
    verification?.payload.commit !== candidate.commit ||
    currentGraph(db, ticket.id).check.state !== "clear"
  )
    fail("Delivery verification is stale");
  requireVerifiedScope(db, ticket, verification);
  return {
    run,
    config,
    artifact,
    candidate,
    ticket,
    specification: spec?.kind === "spec_artifact" ? spec.payload : undefined,
  };
}

function requireDeliveryContracts(db, { config, ticket, specification }) {
  requireCurrentExternalContracts(db, ticket, specification, config.sources, workspaceRoot);
}

function requireCandidate(candidate) {
  try {
    if (readTicketWorktreeCandidate(workspaceRoot, candidate.worktree) === candidate.commit) return;
  } catch {
    fail("Delivery requires the clean verified worktree");
  }
  fail("The Git candidate changed after verification");
}

function deliveryGate(db, run, name, target, required) {
  const select = db.prepare(`SELECT id, gate_name AS name, state, target_ref FROM workflow_run_gates
    WHERE run_id = ? AND gate_name = ? AND target_ref = ? ORDER BY id DESC LIMIT 1`);
  let gate = select.get(run.id, name, target);
  if (!gate) {
    const state = required ? "waiting" : "skipped_by_config";
    db.prepare(
      `INSERT INTO workflow_run_gates (run_id, phase, gate_name, state, revision, target_ref, created_at)
      VALUES (?, 'deliver', ?, ?, ?, ?, datetime('now'))`,
    ).run(run.id, name, state, run.revision, target);
    gate = select.get(run.id, name, target);
    recordWorkflowTrace(db, run.id, {
      phase_id: run.phase,
      gate_name: name,
      ticket_id: run.ticket_id,
      hook_event: "onHumanGate",
      outcome: state,
    });
    db.prepare("UPDATE workflow_runs SET gate_state = ? WHERE id = ?").run(state, run.id);
  }
  return gate;
}

export function decideDeliveryGate(db, input) {
  return writeTransaction(db, () => {
    const run = getWorkflowRun(db, input.run_id);
    const gate = db
      .prepare(
        `SELECT id, gate_name AS name, state, target_ref FROM workflow_run_gates
      WHERE run_id = ? AND phase = 'deliver' ORDER BY id DESC LIMIT 1`,
      )
      .get(input.run_id);
    if (
      run?.phase !== "deliver" ||
      gate?.id !== input.gate_id ||
      gate.target_ref !== input.target_ref ||
      gate.state !== "waiting"
    )
      fail("Delivery gate is stale");
    if (!["approve", "reject"].includes(input.decision)) fail("Invalid delivery gate decision");
    const context = deliveryContext(db, { ...input, expected_revision: run.revision });
    const { candidate, ticket } = context;
    requireCandidate(candidate);
    if (input.decision === "approve") requireDeliveryContracts(db, context);
    const state = input.decision === "approve" ? "approved" : "rejected";
    db.prepare("UPDATE workflow_run_gates SET state = ? WHERE id = ?").run(state, gate.id);
    db.prepare("UPDATE workflow_runs SET gate_state = ? WHERE id = ?").run(state, run.id);
    appendTicketEvent(
      db,
      ticket.id,
      "ticket.delivery_review_decided",
      {
        ...gate,
        state,
        run_id: run.id,
        commit: candidate.commit,
      },
      "user",
    );
    recordWorkflowTrace(db, run.id, {
      phase_id: run.phase,
      gate_name: gate.name,
      ticket_id: ticket.id,
      hook_event: "onHumanGate",
      outcome: state,
    });
    if (state === "rejected") {
      advanceAgentExecution(db, currentAgentExecution(db, ticket), "failed");
      db.prepare(
        `UPDATE tickets SET status = 'in_progress', local_review = 'pending', progress_percent = 0,
        verification_event_id = NULL, review_verification_event_id = NULL, updated_at = datetime('now') WHERE id = ?`,
      ).run(ticket.id);
      db.prepare(
        `UPDATE ticket_plan_steps SET status = 'pending', detail = '', updated_at = datetime('now')
        WHERE ticket_id = ?`,
      ).run(ticket.id);
      returnDeliveryToTdd(db, run, gate.id);
      if (candidate.feature) refreshHierarchy(db, candidate.feature.ticket_id);
      recordWorkflowTrace(db, run.id, {
        phase_id: "tdd",
        hook_event: "onPhaseEnter",
        ticket_id: ticket.id,
        outcome: "review_rejected",
      });
    }
    return { ...gate, state };
  });
}

function runProvider({ run, config, candidate, ticket }, operation, pr) {
  const [executable, ...args] = config.delivery?.command ?? [];
  if (!executable) fail("Configure a delivery provider in sdd.workspace.json");
  const target = {
    operation,
    idempotency_key: [run.id, candidate.commit, operation].join(":"),
    run_id: run.id,
    ticket_id: ticket.id,
    title: ticket.title,
    commit: candidate.commit,
    ...candidate.worktree,
    branch: `${candidate.worktree.branch}-${candidate.commit}`,
    ...(pr && { pull_request: pr }),
  };
  let result;
  try {
    const output = execFileSync(executable, args, {
      cwd: resolve(workspaceRoot, candidate.worktree.checkout),
      input: JSON.stringify(target),
      encoding: "utf8",
      env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
      timeout: 60_000,
      maxBuffer: 256 * 1024,
      stdio: ["pipe", "pipe", "pipe"],
    });
    result = workflowPullRequest.parse(JSON.parse(output));
  } catch {
    fail("Delivery provider failed during " + operation + ". Retry using the same run.");
  }
  if (result.head !== candidate.commit || (pr && (pr.id !== result.id || pr.url !== result.url)))
    fail("Delivery provider returned a different candidate or pull request");
  return result;
}

function traceTool(db, run, tool, outcome) {
  recordWorkflowTrace(db, run.id, {
    phase_id: run.phase,
    hook_event: "afterToolCall",
    tool_name: tool,
    ticket_id: run.ticket_id,
    outcome,
  });
}

const waiting = (run, gate) => ({ run_id: run.id, phase: run.phase, revision: run.revision, gate });
const canProceed = (gate) => gate.state === "approved" || gate.state === "skipped_by_config";
const deliveryEvent = (ctx, type) =>
  ctx.ticket.events.findLast(
    (event) =>
      event.type === type &&
      event.actor === "runtime" &&
      event.payload.run_id === ctx.run.id &&
      event.payload.commit === ctx.candidate.commit,
  );

export function finishDelivery(db, input) {
  const published = writeTransaction(db, () => {
    const ctx = deliveryContext(db, input);
    const { run, config, candidate, ticket } = ctx;
    const existing = deliveryEvent(ctx, "ticket.delivery_pr_published");
    if (existing) return existing.payload.pull_request;
    if (ticket.status !== "in_progress") fail("Delivery requires an in-progress ticket");
    requireCandidate(candidate);
    const local = deliveryGate(db, run, "local_review", candidate.commit, config.approvals.local_review);
    if (!canProceed(local)) return waiting(run, local);
    requireDeliveryContracts(db, ctx);
    const pr = runProvider(ctx, "ensure_pr");
    if (pr.state !== "open") fail("Expected an open pull request for the verified candidate");
    db.prepare(
      `UPDATE tickets SET status = 'in_review', local_review = ?, head_commit = ?, pr_url = ?,
      pr_status = 'open', updated_at = datetime('now') WHERE id = ?`,
    ).run(local.state === "approved" ? "confirmed" : "skipped", candidate.commit, pr.url, ticket.id);
    appendTicketEvent(
      db,
      ticket.id,
      "ticket.delivery_pr_published",
      {
        run_id: run.id,
        commit: candidate.commit,
        pull_request: pr,
      },
      "runtime",
    );
    db.prepare(
      `INSERT INTO ticket_commits (ticket_id, commit_hash, branch, created_at)
      SELECT ?, ?, ?, datetime('now') WHERE NOT EXISTS
      (SELECT 1 FROM ticket_commits WHERE ticket_id = ? AND commit_hash = ?)`,
    ).run(ticket.id, candidate.commit, candidate.worktree.branch, ticket.id, candidate.commit);
    traceTool(db, run, "create_pr", "ok");
    if (candidate.feature) refreshHierarchy(db, candidate.feature.ticket_id);
    return pr;
  });
  if (published.gate) return published;

  const merged = writeTransaction(db, () => {
    const ctx = deliveryContext(db, input);
    const { run, config, candidate, ticket } = ctx;
    const existing = deliveryEvent(ctx, "ticket.delivery_pr_merged");
    if (existing) return existing.payload.pull_request;
    if (ticket.status !== "in_review") fail("The published ticket is no longer in review");
    requireCandidate(candidate);
    const prReview = deliveryGate(
      db,
      run,
      "pr_review",
      JSON.stringify([published.id, published.head]),
      config.approvals.pr_review,
    );
    if (!canProceed(prReview)) return waiting(run, prReview);
    requireDeliveryContracts(db, ctx);
    const pr = runProvider(ctx, "merge_pr", published);
    if (pr.state !== "merged" || !pr.merge_commit) fail("Provider has not confirmed the merge");
    appendTicketEvent(
      db,
      ticket.id,
      "ticket.delivery_pr_merged",
      {
        run_id: run.id,
        commit: candidate.commit,
        pull_request: pr,
      },
      "runtime",
    );
    traceTool(db, run, "merge_pr", "ok");
    return pr;
  });
  if (merged.gate) return merged;

  return writeTransaction(db, () => {
    const { run, candidate, ticket, artifact } = deliveryContext(db, input);
    try {
      const children = ticket.events.filter((event) => event.actor === "runtime" && event.payload.run_id === run.id);
      for (const prepared of children.filter((event) => event.type === "ticket.child_prepared")) {
        const result = children.find(
          (event) =>
            event.type === "ticket.child_integrated" &&
            event.payload.step_id === prepared.payload.step_id &&
            (prepared.payload.run_revision === undefined ||
              event.payload.run_revision === prepared.payload.run_revision),
        );
        if (result) removeTicketGitWorktree(workspaceRoot, prepared.payload.task, result.payload.commit);
      }
      removeTicketGitWorktree(workspaceRoot, candidate.worktree, candidate.commit);
    } catch {
      fail("Merge is recorded. Resolve the worktree cleanup issue and retry Deliver.");
    }
    traceTool(db, run, "cleanup_worktree", "ok");
    db.prepare(
      "UPDATE tickets SET status = 'closed', pr_status = 'merged', updated_at = datetime('now') WHERE id = ?",
    ).run(ticket.id);
    appendTicketEvent(db, ticket.id, "ticket.closed", { from: ticket.status, to: "closed", run_id: run.id }, "runtime");
    if (candidate.feature) {
      for (const id of candidate.task_ids) {
        const child = ticketWithGuidance(db, id);
        db.prepare(
          "UPDATE tickets SET status = 'closed', progress_percent = 100, updated_at = datetime('now') WHERE id = ?",
        ).run(id);
        appendTicketEvent(
          db,
          id,
          "ticket.closed",
          {
            from: child.status,
            to: "closed",
            run_id: run.id,
            coordinator_ticket_id: ticket.id,
            commit: candidate.commit,
            merge_commit: merged.merge_commit,
          },
          "runtime",
        );
      }
      refreshHierarchy(db, candidate.feature.ticket_id);
    }
    const report = deliveryReport.parse({
      schema_version: 1,
      kind: "delivery_report",
      run_id: run.id,
      ticket_id: ticket.id,
      commit: candidate.commit,
      pull_request: merged,
      worktree_removed: true,
    });
    const id = appendWorkflowArtifact(db, run.id, run.phase, report.kind, report, [`artifact:${artifact.id}`]);
    const receipt = { ...transitionWorkflowRun(db, run.id, input.command_id, input.expected_revision, id), report };
    db.prepare("UPDATE workflow_run_transitions SET receipt_json = ? WHERE run_id = ? AND command_id = ?").run(
      JSON.stringify(receipt),
      run.id,
      input.command_id,
    );
    db.prepare("UPDATE workflow_runs SET gate_state = NULL WHERE id = ?").run(run.id);
    recordWorkflowTrace(db, run.id, { phase_id: "completed", ticket_id: ticket.id, hook_event: "onPhaseEnter" });
    return receipt;
  });
}
