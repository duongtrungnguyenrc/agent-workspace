import { resolve } from "node:path";
import { z } from "zod";
import { workspaceRoot } from "../../../workspace/paths.mjs";
import { fail } from "../../../cli/errors.mjs";
import { requireAgentContext } from "../../../tickets/application/context/agent-assignment.mjs";
import { refreshHierarchy, ticketWithGuidance } from "../../../tickets/application/ticket-service.mjs";
import { completeIntegratedStep } from "../../../tickets/persistence/ticket-plan.ts";
import { appendTicketEvent } from "../../../tickets/persistence/ticket-history.ts";
import { executeTddCycle, executeTddRed, testInputFingerprint } from "../../filesystem/tdd-execution.ts";
import { readTicketWorktreeCandidate, withTicketSnapshots } from "../../filesystem/git-delivery.ts";
import { executeVerificationChecks } from "../../filesystem/verification-executor.ts";
import { verificationCheck } from "../../contracts/verification.ts";
import { loadWorkspaceConfig } from "../../../workspace/engine-config.ts";
import {
  requireCurrentExternalContracts,
  requireFeatureTaskRevisions,
  resolvedExternalContracts,
} from "../../../tickets/application/managed-ticket-plan.mjs";
import { activeTicketWorkflowRun, currentWorkflowArtifact } from "../../persistence/workflow-run-repository.ts";
import { currentTddEvents } from "../phases/phase3-tdd.mjs";
import { writeTransaction } from "../../persistence/transaction.ts";
import { PolicyDenial } from "../workflow/policy-denial.mjs";

const snapshotPaths = z.strictObject({ red: z.string(), green: z.string() });
const eventType = "ticket.tdd_executed";
const started = "ticket.tdd_started";

function binding(context) {
  return {
    execution_id: context.execution.id,
    assignment_id: context.assignmentId,
    context_fingerprint: context.fingerprint,
    commit: context.head,
  };
}

export function hasTicketTdd(ticket, context) {
  const expected = binding(context);
  const latest = ticket.events.findLast(
    ({ type, payload }) => [started, eventType].includes(type) && payload.execution_id === expected.execution_id,
  );
  return latest?.type === eventType && Object.entries(expected).every(([key, value]) => latest.payload[key] === value);
}

export function requireTicketTdd(ticket, context) {
  if (context?.tdd && !hasTicketTdd(ticket, context)) {
    throw new PolicyDenial(
      "tdd-required",
      "Verification requires native TDD evidence for the current approved assignment and Git candidate",
    );
  }
}

export function checkTicketTddPreflight(db, id, token) {
  const ticket = ticketWithGuidance(db, id);
  const context = requireAgentContext(db, ticket, { assignment_token: token }, "review");
  if (!context?.tdd || context.execution.stage !== "implementing") {
    fail("Native TDD execution requires an implementing ticket with TDD inputs in the approved plan");
  }
  if (!context.clean) throw new PolicyDenial("dirty-candidate", "TDD requires a clean Git candidate");
  return context;
}

export async function verifyIntegratedCandidate(db, run, spec, ticket, root, commit, signal) {
  const { integration, subprojects, plan_steps, worktree } = spec.payload;
  const config = loadWorkspaceConfig(root);
  if (config.config_revision !== run.workspace_config_revision) fail("Workspace configuration changed. Refresh scope.");
  const candidate = resolve(root, worktree.checkout);
  const expectCurrentCandidate = () => {
    if (readTicketWorktreeCandidate(root, worktree) !== commit)
      fail("The integrated candidate changed during verification");
  };
  expectCurrentCandidate();
  requireFeatureTaskRevisions(db, spec.payload);
  const events = currentTddEvents(ticket, run.id);
  const receipts = events.filter((event) => event.type === "ticket.child_integrated");
  if (subprojects && receipts.at(-1)?.payload.integrated_commit !== commit)
    fail("The integrated candidate must be the result of scoped child integration");
  const pins = requireCurrentExternalContracts(db, ticket, spec.payload, config.config.sources, root);
  const resolvedContracts = resolvedExternalContracts(root, worktree.checkout, commit, pins);
  const children = [];
  for (const step of subprojects ? plan_steps : []) {
    const receipt = receipts.find(({ payload }) => payload.step_id === step.step_id);
    const proof = events.find(
      ({ id, type, payload }) =>
        id === receipt?.payload.evidence_id &&
        type === "ticket.child_verified" &&
        payload.plan_revision_id === spec.payload.plan_revision_id &&
        payload.commit === receipt.payload.commit &&
        payload.cycle?.valid === true,
    );
    const task = events.find(
      ({ id, type }) => id === proof?.payload.prepared_event_id && type === "ticket.child_prepared",
    )?.payload.task;
    if (!task || !proof) fail(`Missing scoped native evidence for ${step.step_id}`);
    const {
      command: [executable, ...args],
      ...test
    } = step.native_tdd;
    const binding = { ...worktree, base_commit: proof.payload.base_commit };
    const result = await withTicketSnapshots(root, binding, proof.payload.snapshots, task.scope, (paths) =>
      executeTddCycle(candidate, { ...paths, ...test, executable, args, baseCommit: binding.base_commit }, signal),
    );
    if (result.snapshots.at(-1).commit !== commit) fail("The integrated candidate changed during child replay");
    children.push({ step_id: step.step_id, evidence_id: proof.id, runs: result.runs });
  }
  const checks = [];
  for (const check of integration.checks) {
    expectCurrentCandidate();
    const files = [...new Set(check.testFiles)].sort();
    const testFingerprint = testInputFingerprint(candidate, files);
    const [result] = await executeVerificationChecks(
      root,
      worktree.checkout,
      [
        verificationCheck.parse({
          id: check.id,
          kind: "command",
          enforcement: "block",
          program: "native-test-runner",
          args: check.command,
          cwd: check.cwd ?? ".",
          timeoutMs: 120_000,
          report: "test-cases",
          expectedTestIds: check.testIds,
        }),
      ],
      [],
      new Map([["native-test-runner", check.executable]]),
      signal,
    );
    expectCurrentCandidate();
    if (testFingerprint !== testInputFingerprint(candidate, files))
      fail(`Check ${check.id} changed native test inputs`);
    if (result.outcome !== "passed")
      fail(`Integrated check ${check.id} failed: ${result.diagnostic ?? result.outcome}`);
    checks.push({ id: check.id, testFingerprint, cases: result.cases });
  }
  requireFeatureTaskRevisions(db, spec.payload);
  return { artifact_id: spec.id, commit, checks, children, resolvedContracts };
}

export async function runTicketTdd(db, id, token, input, signal, phase) {
  const redOnly = phase === "red";
  const run = activeTicketWorkflowRun(db, id);
  const spec = run?.phase === "tdd" ? currentWorkflowArtifact(db, run) : undefined;
  const scoped = Boolean(spec?.payload.subprojects);
  if (scoped && redOnly) fail("Run Red on each scoped child. Use an empty JSON input for integrated replay.");
  if (scoped) z.strictObject({}).parse(input);
  const snapshots =
    scoped || (redOnly && input === undefined)
      ? undefined
      : (redOnly ? snapshotPaths.omit({ green: true }) : snapshotPaths).parse(input);
  const contextForCandidate = () => checkTicketTddPreflight(db, id, token);
  // A failed or interrupted replay must leave the candidate blocked. Only the
  // most recent invocation can publish evidence, even if two runners overlap.
  const { context, attempt } = writeTransaction(db, () => {
    const context = contextForCandidate();
    const attempt = appendTicketEvent(
      db,
      id,
      started,
      { ...binding(context), phase: redOnly ? "red" : "cycle" },
      "runtime",
    );
    return { context, attempt };
  });
  const expected = binding(context);
  const [executable, ...args] = JSON.parse(context.command);
  const { command: _plannedCommand, ...testInputs } = context.tdd;
  const plan = {
    ...(snapshots ?? { red: resolve(workspaceRoot, context.checkout) }),
    ...testInputs,
    baseCommit: context.baseCommit,
    executable,
    args,
  };
  const result = scoped
    ? { valid: true }
    : redOnly
      ? await executeTddRed(plan, signal, context.head)
      : await executeTddCycle(resolve(workspaceRoot, context.checkout), plan, signal);
  if (!redOnly && spec?.payload.integration) {
    result.integration = await verifyIntegratedCandidate(
      db,
      run,
      spec,
      ticketWithGuidance(db, id),
      workspaceRoot,
      expected.commit,
      signal,
    );
  }
  return writeTransaction(db, () => {
    const current = binding(contextForCandidate());
    const latest = ticketWithGuidance(db, id).events.findLast((e) => e.type === started);
    if (latest?.id !== attempt) fail("A more recent TDD execution superseded this run");
    if (
      Object.entries(expected).some(([key, value]) => current[key] !== value) ||
      (!redOnly && (scoped ? result.integration?.commit : result.snapshots[2].commit) !== current.commit) ||
      (spec?.payload.integration && currentWorkflowArtifact(db, activeTicketWorkflowRun(db, id) ?? run)?.id !== spec.id)
    ) {
      fail("Approved assignment or Git candidate changed during native TDD execution");
    }
    if (!redOnly && spec?.payload.integration?.external_contracts?.length) {
      requireCurrentExternalContracts(
        db,
        ticketWithGuidance(db, id),
        spec.payload,
        loadWorkspaceConfig(workspaceRoot).config.sources,
        workspaceRoot,
      );
    }
    const event_id = appendTicketEvent(
      db,
      id,
      redOnly ? "ticket.tdd_red" : eventType,
      {
        ...result,
        ...current,
        attempt,
        ...(redOnly && { review_binding: context.reviewBinding, branch: context.branch }),
      },
      "runtime",
    );
    if (!redOnly && spec?.payload.feature) {
      const ticket = ticketWithGuidance(db, id);
      for (const step of ticket.plan_steps) completeIntegratedStep(db, ticket.id, step.position, current.commit);
      refreshHierarchy(db, spec.payload.feature.ticket_id);
    }
    return { event_id, ...result };
  });
}
