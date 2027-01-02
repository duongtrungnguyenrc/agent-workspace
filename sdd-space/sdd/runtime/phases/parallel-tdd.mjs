import { currentTddEvents } from "./phase3-tdd.mjs";
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import { z } from "zod";
import { gitCommitId } from "../../contracts/workflow-artifacts.ts";
import { fail } from "../../../cli/errors.mjs";
import { refreshHierarchy, ticketWithGuidance } from "../../../tickets/application/ticket-service.mjs";
import { appendTicketEvent } from "../../../tickets/persistence/ticket-history.ts";
import { completeIntegratedStep } from "../../../tickets/persistence/ticket-plan.ts";
import { loadWorkspaceConfig } from "../../../workspace/engine-config.ts";
import {
  externalContractIssues,
  requireFeatureTaskRevisions,
  resolvedExternalContracts,
  scopedFeatureContext,
} from "../../../tickets/application/managed-ticket-plan.mjs";
import { workspaceRoot } from "../../../workspace/paths.mjs";
import {
  checkChildWriteScope,
  inspectTicketGitWorktree,
  integrateTicketGitWorktree,
  prepareTicketGitWorktree,
  readTicketWorktreeCandidate,
  recoverScopedMerge,
  withTicketSnapshots,
} from "../../filesystem/git-delivery.ts";
import { executeTddCycle } from "../../filesystem/tdd-execution.ts";
import {
  activeTicketWorkflowRun,
  currentWorkflowArtifact,
  getWorkflowRun,
  recordWorkflowTrace,
} from "../../persistence/workflow-run-repository.ts";
import { writeTransaction } from "../../persistence/transaction.ts";

function parallelContext(db, input, root) {
  const run = getWorkflowRun(db, input.run_id);
  if (!run?.ticket_id || run.phase !== "tdd" || run.revision !== input.expected_revision)
    fail("Parallel execution requires the current TDD phase");
  const config = loadWorkspaceConfig(root);
  if (run.workspace_config_revision !== config.config_revision) fail("Workspace configuration changed. Refresh scope.");
  const spec = currentWorkflowArtifact(db, run);
  const ticket = ticketWithGuidance(db, run.ticket_id);
  if (
    spec?.kind !== "spec_artifact" ||
    !spec.payload.worktree ||
    ticket.status !== "in_progress" ||
    spec.payload.knowledge_revision_id !== ticket.knowledge_revisions[0]?.revision_id ||
    (spec.payload.subprojects && spec.payload.plan_revision_id !== ticket.approved_revision_id)
  )
    fail("Parallel execution requires the current approved plan and worktree");
  const { worktree, plan_steps } = spec.payload;
  const feature = requireFeatureTaskRevisions(db, spec.payload);
  const events = currentTddEvents(ticket, run.id);
  return {
    run,
    worktree,
    plan_steps,
    events,
    ticket,
    spec,
    feature,
    sources: config.config.sources,
    scoped: Boolean(spec.payload.subprojects),
  };
}

function externalPrerequisiteIssues(db, context, step, root) {
  if (!step.ticket_id) return [];
  const pins = (context.spec.payload.integration?.external_contracts ?? []).filter((pin) =>
    step.consumes?.includes(pin.contract),
  );
  return pins.length
    ? externalContractIssues(db, context.ticket, context.worktree.repository, context.sources, pins, root, [step])
    : [];
}

const workerPromptPrefix = "SDD task assignment: ";
const workerPromptHeader = (task) => `${workerPromptPrefix}${task.agent_id} ${task.branch}`;

function assignmentForDispatch(task, feature, step) {
  return {
    ...task,
    prompt_header: workerPromptHeader(task),
    ...(feature && !task.feature_context && { feature_context: scopedFeatureContext(feature, step) }),
  };
}

function currentPreparedChild(db, run, match, root) {
  if (!run) fail("Parallel execution requires the current TDD phase");
  const context = parallelContext(db, { run_id: run.id, expected_revision: run.revision }, root);
  const prepared = context.events.find(
    ({ type, payload }) => type === "ticket.child_prepared" && payload.task && match(payload.task),
  );
  const task = prepared?.payload.task;
  const step = context.plan_steps.find(({ step_id }) => step_id === prepared?.payload.step_id);
  if (
    !context.scoped ||
    !task ||
    !step ||
    task.plan_revision_id !== context.spec.payload.plan_revision_id ||
    (step.ticket_id && task.task_plan_revision_id !== step.plan_revision_id) ||
    context.events.some(({ type, payload }) => type === "ticket.child_integrated" && payload.step_id === step.step_id)
  )
    fail("Use the current prepared child worktree for this task");
  const issues = externalPrerequisiteIssues(db, context, step, root);
  if (issues.length) fail(issues.join("\n"));
  try {
    inspectTicketGitWorktree(root, task);
  } catch {
    fail("The prepared child branch or checkout no longer matches the assignment");
  }
  return { task, step, feature: context.feature };
}

export function preparedChildForNativeAction(db, repo, root = workspaceRoot) {
  const run = activeTicketWorkflowRun(db, repo.scope);
  if (run && currentWorkflowArtifact(db, run)?.payload.worktree?.checkout === repo.checkout) return null;
  const { step } = currentPreparedChild(
    db,
    run,
    (task) => task.checkout === repo.checkout && task.branch === repo.branch,
    root,
  );
  return { id: step.ticket_id ?? run.ticket_id, scope: step.write_scope };
}

export function preparedChildPromptContext(db, prompt, root = workspaceRoot) {
  const header = typeof prompt === "string" && prompt.split(/\r?\n/, 1)[0].trim();
  if (!header || !header.startsWith(workerPromptPrefix)) return null;
  const runId = header.slice(workerPromptPrefix.length).split(":", 1)[0];
  if (!/^[a-f0-9-]{36}$/.test(runId)) fail("Use the prompt header from the prepared child assignment");
  const run = getWorkflowRun(db, runId);
  const { task, step, feature } = currentPreparedChild(db, run, (task) => workerPromptHeader(task) === header, root);
  return { assignment: assignmentForDispatch(task, feature, step) };
}

function stepTrace(db, run, step, hook, outcome) {
  recordWorkflowTrace(db, run.id, {
    phase_id: "tdd",
    step_id: step,
    agent_id: `${run.id}:${step}`,
    parent_agent_id: "runtime",
    hook_event: hook,
    outcome,
    ticket_id: run.ticket_id,
  });
}

function scopedParent(context, root, retry) {
  const { events, worktree, spec } = context;
  const expected =
    events.findLast(({ type }) => type === "ticket.child_integrated")?.payload.integrated_commit ??
    spec.payload.integration_base ??
    worktree.base_commit;
  const head = readTicketWorktreeCandidate(root, worktree);
  if (head === expected) return { head, recovered: false };
  if (retry && recoverScopedMerge(root, worktree, head, expected, retry.commit, retry.scope))
    return { head, recovered: true };
  fail("The parent candidate changed outside scoped integration. Reopen SDD to reconcile it.");
}

function reuseUnchangedEvidence(db, context, root) {
  const { spec, run, ticket, plan_steps, events } = context;
  const priorId = spec.payload.previous_spec_id;
  if (!priorId || events.some(({ type }) => type === "ticket.child_prepared")) return false;
  const prior = currentWorkflowArtifact(db, { ...run, current_artifact_id: priorId });
  if (
    !prior?.payload.subprojects ||
    prior.payload.spec_revision_id !== spec.payload.spec_revision_id ||
    JSON.stringify(prior.payload.subprojects) !== JSON.stringify(spec.payload.subprojects) ||
    JSON.stringify(prior.payload.integration?.external_contracts) !==
      JSON.stringify(spec.payload.integration?.external_contracts)
  )
    return false;
  const { head } = scopedParent(context, root);
  const history = ticket.events.filter(({ actor, payload }) => actor === "runtime" && payload.run_id === run.id);
  const byId = new Map(history.map((event) => [event.id, event]));
  const originalSteps = new Map(prior.payload.plan_steps.map((step) => [step.step_id, step]));
  const eligible = new Map();
  for (const [index, step] of plan_steps.entries()) {
    if (JSON.stringify(originalSteps.get(step.step_id)) !== JSON.stringify(step)) continue;
    const previous = history.findLast(
      ({ type, payload }) =>
        type === "ticket.child_integrated" &&
        payload.step_id === step.step_id &&
        byId.get(payload.evidence_id)?.payload.plan_revision_id === prior.payload.plan_revision_id,
    );
    const evidence = byId.get(previous?.payload.evidence_id);
    const prepared = byId.get(evidence?.payload.prepared_event_id);
    if (prepared && evidence?.payload.cycle?.valid)
      eligible.set(step.step_id, { step, index, previous, evidence, prepared });
  }
  const reused = new Set();
  while (eligible.size) {
    const next = [...eligible.values()].find(({ step }) => step.depends_on.every((id) => reused.has(id)));
    if (!next) break;
    const { step, index, previous, evidence, prepared } = next;
    const revision = {
      run_revision: run.revision,
      plan_revision_id: spec.payload.plan_revision_id,
      knowledge_revision_id: spec.payload.knowledge_revision_id,
    };
    const preparedId = appendTicketEvent(
      db,
      ticket.id,
      "ticket.child_prepared",
      {
        ...prepared.payload,
        ...revision,
        task: { ...prepared.payload.task, plan_revision_id: revision.plan_revision_id },
      },
      "runtime",
    );
    const evidenceId = appendTicketEvent(
      db,
      ticket.id,
      "ticket.child_verified",
      {
        ...evidence.payload,
        ...revision,
        prepared_event_id: preparedId,
        reused_from: evidence.id,
      },
      "runtime",
    );
    appendTicketEvent(
      db,
      ticket.id,
      "ticket.child_integrated",
      {
        ...previous.payload,
        ...revision,
        evidence_id: evidenceId,
        integrated_commit: head,
        reused_from: previous.id,
      },
      "runtime",
    );
    if (!step.ticket_id) completeIntegratedStep(db, ticket.id, index + 1, previous.payload.commit);
    stepTrace(db, run, step.step_id, "onSubagentMerge", "reused");
    reused.add(step.step_id);
    eligible.delete(step.step_id);
  }
  return reused.size > 0;
}

export function prepareParallelTdd(db, input, root = workspaceRoot) {
  return writeTransaction(db, () => {
    let context = parallelContext(db, input, root);
    if (context.scoped && reuseUnchangedEvidence(db, context, root)) context = parallelContext(db, input, root);
    const { run, worktree, plan_steps, events, ticket, spec, feature, scoped } = context;
    const integrated = events.filter((event) => event.type === "ticket.child_integrated");
    const complete = new Set(integrated.map((event) => event.payload.step_id));
    if (!scoped) {
      for (const [index, step] of plan_steps.entries()) {
        if (ticket.plan_steps[index]?.status === "completed") complete.add(step.step_id);
      }
    }
    const candidates = plan_steps.filter(
      (step) =>
        (scoped || step.parallel_group) &&
        !complete.has(step.step_id) &&
        step.depends_on.every((id) => complete.has(id)),
    );
    const blocked = candidates.flatMap((step) => {
      const issues = externalPrerequisiteIssues(db, context, step, root);
      return issues.length ? [{ step_id: step.step_id, ticket_id: step.ticket_id, issues }] : [];
    });
    const ready = candidates.filter((step) => !blocked.some((item) => item.step_id === step.step_id));
    const pending = events.filter(
      (event) => event.type === "ticket.child_prepared" && !complete.has(event.payload.step_id),
    );
    const group = pending.length
      ? undefined
      : ready.find((step) => ready.filter((other) => other.parallel_group === step.parallel_group).length > 1)
          ?.parallel_group;
    const tasks = [];
    const chosenPaths = pending.flatMap(({ payload }) => payload.task.scope);
    const scopedBase = scoped ? scopedParent(context, root).head : undefined;
    const latestScope =
      scoped &&
      ticket.events.findLast(
        ({ payload, type }) =>
          payload.run_id === run.id && ["ticket.sdd_reopened", "ticket.delivery_review_decided"].includes(type),
      );
    if (
      latestScope?.type === "ticket.delivery_review_decided" &&
      latestScope.payload.state === "rejected" &&
      latestScope.payload.commit === scopedBase
    )
      fail("Reopen SDD to revise the scoped plan for the rejected candidate");
    const replanned = ticket.events.some(
      (event) => event.type === "ticket.sdd_reopened" && event.payload.run_id === run.id,
    );
    for (const step of ready) {
      const existing = events.find(
        (event) => event.type === "ticket.child_prepared" && event.payload.step_id === step.step_id,
      );
      if (existing) {
        const task = existing.payload.task;
        tasks.push(scoped ? assignmentForDispatch(task, feature, step) : task);
        continue;
      }
      if (scoped) {
        if (overlapsScope(step.write_scope, chosenPaths)) continue;
      } else if (step.parallel_group !== group) continue;
      let child;
      try {
        child = prepareTicketGitWorktree(
          root,
          worktree.repository,
          ticket.id,
          run.id,
          scopedBase ?? readTicketWorktreeCandidate(root, worktree),
          { stepId: replanned ? `${run.revision}:${step.step_id}` : step.step_id, sourceBase: worktree.base_commit },
        );
      } catch (error) {
        fail("Unable to provision child worktree: " + error.message);
      }
      const task = {
        agent_id: `${run.id}:${step.step_id}`,
        parent_agent_id: "runtime",
        step,
        scope: step.write_scope,
        checkout: child.checkout,
        repository: child.repository,
        branch: child.branch,
        base_commit: child.commit,
        ...(feature && { feature_context: scopedFeatureContext(feature, step) }),
        ...(step.ticket_id && {
          ticket_id: step.ticket_id,
          task_plan_revision_id: step.plan_revision_id,
          knowledge_revision_id: step.knowledge_revision_id,
          execution_plan: ticketWithGuidance(db, step.ticket_id).execution_plan,
        }),
        ...(scoped && {
          plan_revision_id: spec.payload.plan_revision_id,
          contract_sources: plan_steps.flatMap((provider) => {
            const contracts = provider.provides?.filter((id) => step.consumes?.includes(id));
            const commit = integrated.find((event) => event.payload.step_id === provider.step_id)?.payload.commit;
            return contracts?.length && commit ? [{ step_id: provider.step_id, commit, contracts }] : [];
          }),
          ...(spec.payload.feature && {
            external_contracts: (spec.payload.integration?.external_contracts ?? []).filter((pin) =>
              step.consumes?.includes(pin.contract),
            ),
          }),
        }),
      };
      appendTicketEvent(
        db,
        ticket.id,
        "ticket.child_prepared",
        { run_id: run.id, run_revision: run.revision, step_id: step.step_id, task },
        "runtime",
      );
      if (task.ticket_id) {
        db.prepare("UPDATE tickets SET status = 'in_progress', updated_at = datetime('now') WHERE id = ?").run(
          task.ticket_id,
        );
        appendTicketEvent(
          db,
          task.ticket_id,
          "ticket.child_assigned",
          {
            run_id: run.id,
            run_revision: run.revision,
            coordinator_ticket_id: ticket.id,
            plan_revision_id: task.task_plan_revision_id,
            checkout: task.checkout,
            base_commit: task.base_commit,
          },
          "runtime",
        );
        refreshHierarchy(db, spec.payload.feature.ticket_id);
      }
      stepTrace(db, run, step.step_id, "onSubagentSpawn", "prepared");
      tasks.push(scoped ? assignmentForDispatch(task, feature, step) : task);
      chosenPaths.push(...step.write_scope);
    }
    return {
      run_id: run.id,
      tasks,
      mode: tasks.length ? "parallel" : "sequential",
      ...(blocked.length && { blocked }),
    };
  });
}

function overlapsScope(scope, selected) {
  return scope.some((path) =>
    selected.some((other) => path === other || path.startsWith(other + "/") || other.startsWith(path + "/")),
  );
}

export function integrateParallelTdd(db, input, root = workspaceRoot, owner = undefined) {
  const context = parallelContext(db, input, root);
  if (
    !context.scoped ||
    context.events.some((event) => event.type === "ticket.child_integrated" && event.payload.step_id === input.step_id)
  ) {
    return mergePreparedStep(db, input, root, owner);
  }
  return verifyPreparedStep(db, input, root, owner);
}

function preparedStep(db, context, input, owner, root) {
  const { run, events } = context;
  const prepared = events.find(
    (event) => event.type === "ticket.child_prepared" && event.payload.step_id === input.step_id,
  );
  if (!prepared) fail("No child worktree is assigned to this step");
  const issues = externalPrerequisiteIssues(db, context, prepared.payload.task.step, root);
  if (issues.length) fail(issues.join("\n"));
  const claim = db
    .prepare("SELECT owner FROM workflow_child_claims WHERE run_id = ? AND step_id = ? AND expires_at > ?")
    .get(run.id, input.step_id, Date.now());
  if (claim && claim.owner !== owner) fail("This child is still executing in its worktree");
  return prepared;
}

async function verifyPreparedStep(db, input, root, owner) {
  const context = parallelContext(db, input, root);
  const prepared = preparedStep(db, context, input, owner, root);
  const task = prepared.payload.task;
  const candidate = () => readTicketWorktreeCandidate(root, task, (paths) => checkChildWriteScope(paths, task.scope));
  if (candidate() !== input.commit) fail("Child checkout does not match the submitted Git commit");
  const resolvedContracts = resolvedExternalContracts(root, task.checkout, input.commit, task.external_contracts ?? []);
  const proof = childEvidence(context, input, prepared);
  if (!proof) {
    if (!input.snapshots) fail("Scoped child integration requires Red and Green snapshots for native evidence");
    const {
      command: [executable, ...args],
      ...test
    } = task.step.native_tdd;
    const cycle = await withTicketSnapshots(root, task, input.snapshots, task.scope, (paths) =>
      executeTddCycle(
        resolve(root, task.checkout),
        {
          ...paths,
          ...test,
          executable,
          args,
          baseCommit: task.base_commit,
        },
        AbortSignal.timeout(120_000),
      ),
    );
    writeTransaction(db, () => {
      const current = parallelContext(db, input, root);
      const currentPrepared = preparedStep(db, current, input, owner, root);
      if (
        currentPrepared.id !== prepared.id ||
        candidate() !== input.commit ||
        cycle.snapshots.at(-1).commit !== input.commit
      )
        fail("Child assignment or candidate changed during native verification");
      if (!childEvidence(current, input, prepared))
        appendTicketEvent(
          db,
          context.ticket.id,
          "ticket.child_verified",
          {
            run_id: context.run.id,
            run_revision: context.run.revision,
            plan_revision_id: task.plan_revision_id,
            step_id: input.step_id,
            prepared_event_id: prepared.id,
            commit: input.commit,
            base_commit: task.base_commit,
            snapshots: input.snapshots,
            cycle,
            ...(resolvedContracts.length && { resolved_contracts: resolvedContracts }),
          },
          "runtime",
        );
    });
  }
  return mergePreparedStep(db, input, root, owner);
}

function childEvidence(context, input, prepared) {
  return context.events.find(
    ({ type, payload }) =>
      type === "ticket.child_verified" &&
      payload.prepared_event_id === prepared.id &&
      payload.plan_revision_id === context.spec.payload.plan_revision_id &&
      payload.commit === input.commit &&
      payload.cycle?.valid === true &&
      (!input.snapshots ||
        (payload.snapshots.red === input.snapshots.red && payload.snapshots.green === input.snapshots.green)),
  );
}

function mergePreparedStep(db, input, root, owner) {
  return writeTransaction(db, () => {
    const context = parallelContext(db, input, root);
    const { run, worktree, events, ticket, plan_steps, scoped } = context;
    const prior = events.find(
      (event) => event.type === "ticket.child_integrated" && event.payload.step_id === input.step_id,
    );
    if (prior) {
      if (prior.payload.commit !== input.commit) fail("This step already integrated a different commit");
      const { knowledge_revision_id: _revision, ...receipt } = prior.payload;
      return receipt;
    }
    const prepared = preparedStep(db, context, input, owner, root);
    const evidence = scoped && childEvidence(context, input, prepared);
    if (scoped && !evidence) fail("Scoped child integration requires current native evidence");
    let candidate;
    try {
      const task = prepared.payload.task;
      const parent = scoped ? scopedParent(context, root, { commit: input.commit, scope: task.scope }) : undefined;
      if (parent?.recovered && readTicketWorktreeCandidate(root, task) !== input.commit)
        fail("Child checkout changed after scoped integration");
      candidate = parent?.recovered
        ? parent.head
        : integrateTicketGitWorktree(root, worktree, task, input.commit, task.scope);
    } catch (error) {
      fail(error.message);
    }
    const receipt = {
      run_id: run.id,
      run_revision: run.revision,
      step_id: input.step_id,
      commit: input.commit,
      integrated_commit: candidate,
      ...(evidence && { evidence_id: evidence.id }),
      ...(prepared.payload.task.ticket_id && { ticket_id: prepared.payload.task.ticket_id }),
    };
    appendTicketEvent(db, ticket.id, "ticket.child_integrated", receipt, "runtime");
    if (scoped) {
      const position = plan_steps.findIndex((step) => step.step_id === input.step_id) + 1;
      if (receipt.ticket_id) {
        const task = ticketWithGuidance(db, receipt.ticket_id);
        for (const step of task.plan_steps) completeIntegratedStep(db, task.id, step.position, input.commit);
        db.prepare(
          "UPDATE tickets SET status = 'ready_to_deliver', progress_percent = 100, updated_at = datetime('now') WHERE id = ?",
        ).run(task.id);
        appendTicketEvent(
          db,
          task.id,
          "ticket.child_integrated",
          {
            ...receipt,
            coordinator_ticket_id: ticket.id,
            plan_revision_id: task.approved_revision_id,
          },
          "runtime",
        );
        refreshHierarchy(db, task.parent_id);
      } else {
        completeIntegratedStep(db, ticket.id, position, input.commit);
      }
    }
    stepTrace(db, run, input.step_id, "onSubagentMerge", "integrated");
    return receipt;
  });
}

export const childSnapshotRefs = z.strictObject({ red: gitCommitId, green: gitCommitId });
const workerOutput = z.object({ commit: gitCommitId, snapshots: childSnapshotRefs.optional() });
const timeout = 120_000;

function runChild([command, ...args], task, root) {
  return new Promise((resolveResult, reject) => {
    const env = { ...process.env };
    for (const name of Object.keys(env)) {
      if (name.startsWith("SDD_")) delete env[name];
    }
    const child = execFile(
      command,
      args,
      {
        cwd: resolve(root, task.checkout),
        env,
        timeout,
        killSignal: "SIGKILL",
        maxBuffer: 512 * 1024,
      },
      (error, stdout) => {
        if (error) return reject(error);
        try {
          resolveResult(workerOutput.parse(JSON.parse(stdout)));
        } catch (parseError) {
          reject(parseError);
        }
      },
    );
    child.stdin.on("error", () => {});
    child.stdin.end(JSON.stringify(task));
  });
}

export async function executeParallelTdd(db, input, root = workspaceRoot) {
  const { run, scoped } = parallelContext(db, input, root);
  const command = loadWorkspaceConfig(root).config.parallel?.command;
  if (!command) {
    if (!scoped) return { run_id: run.id, tasks: [], mode: "sequential" };
    const prepared = prepareParallelTdd(db, input, root);
    return { ...prepared, tasks: prepared.tasks.slice(0, 1), mode: "sequential" };
  }
  const provisioned = prepareParallelTdd(db, input, root);
  if (!provisioned.tasks.length) return provisioned;
  const owner = randomUUID();
  const claimed = writeTransaction(db, () => {
    parallelContext(db, input, root);
    const now = Date.now();
    const claim = db.prepare(`INSERT INTO workflow_child_claims (run_id, step_id, owner, expires_at)
      VALUES (?, ?, ?, ?) ON CONFLICT(run_id, step_id) DO UPDATE
      SET owner = excluded.owner, expires_at = excluded.expires_at WHERE workflow_child_claims.expires_at <= ?`);
    return provisioned.tasks.slice(0, 4).filter((task) => {
      const accepted = claim.run(run.id, task.step.step_id, owner, now + 2 * timeout + 30_000, now).changes === 1;
      if (accepted) stepTrace(db, run, task.step.step_id, "onSubagentSpawn", "running");
      return accepted;
    });
  });
  const results = await Promise.all(
    claimed.map(async (task) => {
      const step_id = task.step.step_id;
      try {
        const output = await runChild(command, task, root);
        const receipt = await integrateParallelTdd(db, { ...input, step_id, ...output }, root, owner);
        return { ...receipt, status: "integrated" };
      } catch {
        stepTrace(db, run, step_id, "onSubagentMerge", "failed");
        return {
          step_id,
          status: "failed",
          message: "Worker failed or its commit could not be integrated. Inspect its worktree and retry.",
        };
      } finally {
        db.prepare("DELETE FROM workflow_child_claims WHERE run_id = ? AND step_id = ? AND owner = ?").run(
          run.id,
          step_id,
          owner,
        );
      }
    }),
  );
  return {
    run_id: run.id,
    mode: "parallel",
    results,
    ...(provisioned.blocked && { blocked: provisioned.blocked }),
    already_running: provisioned.tasks.length > 0 && !claimed.length,
  };
}
