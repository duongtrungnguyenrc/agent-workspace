import { currentTddEvents } from "./phase3-tdd.mjs";
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import { z } from "zod";
import { gitCommitId } from "../../contracts/workflow-artifacts.ts";
import { fail } from "../../../cli/errors.mjs";
import { ticketWithGuidance } from "../../../tickets/application/ticket-service.mjs";
import { appendTicketEvent } from "../../../tickets/persistence/ticket-history.ts";
import { loadWorkspaceConfig } from "../../../workspace/engine-config.ts";
import { workspaceRoot } from "../../../workspace/paths.mjs";
import {
  integrateTicketGitWorktree,
  prepareTicketGitWorktree,
  readTicketWorktreeCandidate,
} from "../../filesystem/git-delivery.ts";
import {
  currentWorkflowArtifact,
  getWorkflowRun,
  recordWorkflowTrace,
} from "../../persistence/workflow-run-repository.ts";
import { writeTransaction } from "../../persistence/transaction.ts";

function parallelContext(db, input, root) {
  const run = getWorkflowRun(db, input.run_id);
  if (!run?.ticket_id || run.phase !== "tdd" || run.revision !== input.expected_revision)
    fail("Parallel execution requires the current TDD phase");
  if (run.workspace_config_revision !== loadWorkspaceConfig(root).config_revision)
    fail("Workspace configuration changed. Refresh scope.");
  const spec = currentWorkflowArtifact(db, run);
  const ticket = ticketWithGuidance(db, run.ticket_id);
  if (
    spec?.kind !== "spec_artifact" ||
    !spec.payload.worktree ||
    ticket.status !== "in_progress" ||
    spec.payload.knowledge_revision_id !== ticket.knowledge_revisions[0]?.revision_id
  )
    fail("Parallel execution requires the current approved plan and worktree");
  const { worktree, plan_steps } = spec.payload;
  const events = currentTddEvents(ticket, run.id);
  return { run, worktree, plan_steps, events, ticket };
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

export function prepareParallelTdd(db, input, root = workspaceRoot) {
  return writeTransaction(db, () => {
    const { run, worktree, plan_steps, events, ticket } = parallelContext(db, input, root);
    const complete = new Set(events.filter((e) => e.type === "ticket.child_integrated").map((e) => e.payload.step_id));
    for (const [index, step] of plan_steps.entries()) {
      if (ticket.plan_steps[index]?.status === "completed") complete.add(step.step_id);
    }
    const ready = plan_steps.filter(
      (step) => step.parallel_group && !complete.has(step.step_id) && step.depends_on.every((id) => complete.has(id)),
    );
    const pending = events.filter(
      (event) => event.type === "ticket.child_prepared" && !complete.has(event.payload.step_id),
    );
    const group = pending.length
      ? undefined
      : ready.find((step) => ready.filter((other) => other.parallel_group === step.parallel_group).length > 1)
          ?.parallel_group;
    const tasks = [];
    const replanned = ticket.events.some(
      (event) => event.type === "ticket.sdd_reopened" && event.payload.run_id === run.id,
    );
    for (const step of ready) {
      const existing = events.find(
        (event) => event.type === "ticket.child_prepared" && event.payload.step_id === step.step_id,
      );
      if (existing) {
        tasks.push(existing.payload.task);
        continue;
      }
      if (step.parallel_group !== group) continue;
      let child;
      try {
        child = prepareTicketGitWorktree(
          root,
          worktree.repository,
          ticket.id,
          run.id,
          readTicketWorktreeCandidate(root, worktree),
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
      };
      appendTicketEvent(
        db,
        ticket.id,
        "ticket.child_prepared",
        { run_id: run.id, run_revision: run.revision, step_id: step.step_id, task },
        "runtime",
      );
      stepTrace(db, run, step.step_id, "onSubagentSpawn", "prepared");
      tasks.push(task);
    }
    return { run_id: run.id, tasks, mode: tasks.length ? "parallel" : "sequential" };
  });
}

export function integrateParallelTdd(db, input, root = workspaceRoot, owner = undefined) {
  return writeTransaction(db, () => {
    const { run, worktree, events, ticket } = parallelContext(db, input, root);
    const prior = events.find(
      (event) => event.type === "ticket.child_integrated" && event.payload.step_id === input.step_id,
    );
    if (prior) {
      if (prior.payload.commit !== input.commit) fail("This step already integrated a different commit");
      const { knowledge_revision_id: _revision, ...receipt } = prior.payload;
      return receipt;
    }
    const prepared = events.find(
      (event) => event.type === "ticket.child_prepared" && event.payload.step_id === input.step_id,
    );
    if (!prepared) fail("No child worktree is assigned to this step");
    const claim = db
      .prepare(
        `SELECT owner FROM workflow_child_claims
      WHERE run_id = ? AND step_id = ? AND expires_at > ?`,
      )
      .get(run.id, input.step_id, Date.now());
    if (claim && claim.owner !== owner) fail("This child is still executing in its worktree");
    let candidate;
    try {
      const task = prepared.payload.task;
      candidate = integrateTicketGitWorktree(root, worktree, task, input.commit, task.scope);
    } catch (error) {
      fail(error.message);
    }
    const receipt = {
      run_id: run.id,
      run_revision: run.revision,
      step_id: input.step_id,
      commit: input.commit,
      integrated_commit: candidate,
    };
    appendTicketEvent(db, ticket.id, "ticket.child_integrated", receipt, "runtime");
    stepTrace(db, run, input.step_id, "onSubagentMerge", "integrated");
    return receipt;
  });
}

const workerOutput = z.object({ commit: gitCommitId });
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
  const { run } = parallelContext(db, input, root);
  const command = loadWorkspaceConfig(root).config.parallel?.command;
  if (!command) return { run_id: run.id, tasks: [], mode: "sequential" };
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
      const accepted = claim.run(run.id, task.step.step_id, owner, now + timeout + 30_000, now).changes === 1;
      if (accepted) stepTrace(db, run, task.step.step_id, "onSubagentSpawn", "running");
      return accepted;
    });
  });
  const results = await Promise.all(
    claimed.map(async (task) => {
      const step_id = task.step.step_id;
      try {
        const { commit } = await runChild(command, task, root);
        const receipt = integrateParallelTdd(db, { ...input, step_id, commit }, root, owner);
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
    already_running: provisioned.tasks.length > 0 && !claimed.length,
  };
}
