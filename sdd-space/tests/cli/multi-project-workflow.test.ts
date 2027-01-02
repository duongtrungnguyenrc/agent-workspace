import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { checkSddPlan } from "../../sdd/runtime/phases/phase2-sdd.mjs";
import { integrateParallelTdd, prepareParallelTdd } from "../../sdd/runtime/phases/parallel-tdd.mjs";
import { loadWorkspaceConfig } from "../../workspace/engine-config.ts";
import { prepareTicketGitWorktree } from "../../sdd/filesystem/git-delivery.ts";
import {
  appendWorkflowArtifact,
  associateWorkflowSession,
  currentWorkflowArtifact,
  getWorkflowRun,
  openWorkflowRun,
} from "../../sdd/persistence/workflow-run-repository.ts";
import { openWorkspaceDatabase } from "../../sdd/persistence/workspace-database.ts";
import { appendTicketEvent } from "../../tickets/persistence/ticket-history.ts";
import { syncPlanSteps } from "../../tickets/persistence/ticket-plan.ts";
import { ticketWithGuidance } from "../../tickets/application/ticket-service.mjs";
import { parseParallelPlan } from "../../tickets/application/managed-ticket-plan.mjs";
import { persistTicketApproval } from "../../tickets/persistence/ticket-approval.ts";
import { advanceAgentExecution, openAgentExecution } from "../../sdd/runtime/execution/agent-execution.mjs";

const consumer = "source/jobs";
const provider = "source/contracts";
const projects = ["modules/types", "clients/tool", "services/jobs", "plugins/alerting"];
const layout = { projects };
const sourceSpec = `## Product Context
SCN-1 Read status. CT-1 Status response.
## Objective
Deliver a compatible status feature.
## Acceptance Criteria
- AC-1 (SCN-1, CT-1): All consumers display ready.
## Constraints
Pin the schema revision.
## Out of Scope
Job creation.`;
const command = (file: string) => [process.execPath, "--test", "--test-reporter=./reporter.mjs", file];
const native = (project: string) => ({
  criterionId: "AC-1",
  testId: "status is ready",
  expectedRedAssertion: "status-ready",
  command: command(project + "/status.test.mjs"),
  testFiles: ["reporter.mjs", project + "/status.test.mjs"],
});
const check = (id: string, kind: string, testId: string, project?: string) => ({
  id,
  kind,
  testIds: [testId],
  ...(project && { project }),
  command: ["--test", "--test-reporter=./reporter.mjs", "--test-name-pattern=^" + testId + "$", "integration.test.mjs"],
  executable: process.execPath,
  testFiles: ["integration.test.mjs", "reporter.mjs"],
});
const checks = [
  check("contracts", "contract", "schema agrees with consumers"),
  ...projects.map((project, index) => check("regression-" + index, "regression", "regression " + project, project)),
  check("feature", "feature", "all consumers display ready"),
];

function fixture(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), "sdd-multi-verification-"));
  const db = openWorkspaceDatabase(join(root, "workspace.sqlite"));
  t.after(() => {
    db.close();
    rmSync(root, { recursive: true, force: true });
  });
  const git = (cwd: string, ...args: string[]) =>
    execFileSync("git", args, { cwd: join(root, cwd), encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
  const init = (repo: string) => {
    mkdirSync(join(root, repo), { recursive: true });
    git(repo, "init", "-q", "-b", "main");
    git(repo, "config", "user.name", "Test");
    git(repo, "config", "user.email", "test@example.org");
    git(repo, "config", "commit.gpgSign", "false");
  };
  init(consumer);
  init(provider);
  for (const project of projects) {
    mkdirSync(join(root, consumer, project), { recursive: true });
    writeFileSync(join(root, consumer, project, "value.mjs"), "export const value = 0;\n");
    writeFileSync(join(root, consumer, project, "package.json"), JSON.stringify({ name: project.split("/").at(-1) }));
  }
  copyFileSync(new URL("../fixtures/tdd-node-reporter.mjs", import.meta.url), join(root, consumer, "reporter.mjs"));
  writeFileSync(
    join(root, consumer, "integration.test.mjs"),
    `
import {test} from "node:test";
import assert from "node:assert/strict";
const projects = ${JSON.stringify(projects)};
const values = await Promise.all(projects.map(async (project) => (await import("./" + project + "/value.mjs")).value));
test("schema agrees with consumers", () => assert.ok(values.every((value) => value === values[0])));
for (const [index, project] of projects.entries()) {
  test("regression " + project, () => assert.equal(values[index], 1));
}
test("all consumers display ready", () => assert.deepEqual(values, [1, 1, 1, 1]));
`,
  );
  writeFileSync(join(root, provider, "contract.json"), '{"status":"ready"}\n');
  writeFileSync(join(root, consumer, projects[0], "contract.json"), '{"status":"waiting"}\n');
  for (const repo of [consumer, provider]) {
    git(repo, "add", ".");
    git(repo, "commit", "-qm", "base");
  }
  const base = git(consumer, "rev-parse", "HEAD");
  const providerCommit = git(provider, "rev-parse", "HEAD");
  writeFileSync(
    join(root, "sdd.workspace.json"),
    JSON.stringify({
      version: 1,
      sources: [consumer, provider],
      approvals: { sdd_review: true, local_review: true, pr_review: true },
    }),
  );
  const config = loadWorkspaceConfig(root);
  const run = openWorkflowRun(db, config.config_revision);
  const plan = (integration: { external_contracts?: unknown[]; checks: object[]; tasks?: number[] }) =>
    [
      `## Planning revision
| Root | Branch | Commit | Changes |
| --- | --- | --- | --- |
| ${consumer} | main | ${base} | Clean |

Dependencies: None.

## Scenario and contract coverage
| Scenario | Criteria | Contract | Steps | Cases |
| --- | --- | --- | --- | --- |
| SCN-1 | AC-1 | CT-1 | P1, P2, P3, P4 | TDD-01 |

## Project steps`,
      ...projects.map(
        (project, index) => `- [ ] P${index + 1}. Change ${project}
  - project: ${project}
  - rule_ids: CON-001
  - write_scope: ${project}
  - acceptance_ids: AC-1
  - ${
    index === 0
      ? integration.external_contracts?.length
        ? "consumes: CT-1"
        : "provides: CT-1"
      : "consumes: CT-1\n  - depends_on: P1."
  }
  - native_tdd: ${JSON.stringify(native(project))}`,
      ),
      "  - Cases: TDD-01 status is ready\n  - Verify: Run native tests.",
      "## Integrated verification\n```sdd-integration\n" + JSON.stringify(integration) + "\n```",
      "## Native TDD input\n```sdd-tdd\n" + JSON.stringify(native(projects[0])) + "\n```",
    ].join("\n");
  db.prepare(
    "INSERT INTO tickets (title, type, status, specification, execution_plan, approved_revision_id, created_at, updated_at) VALUES ('Jobs', 'task', 'open', ?, '', 2, datetime('now'), datetime('now'))",
  ).run(sourceSpec);
  db.exec(`
    INSERT INTO ticket_revisions (ticket_id, kind, content, created_at) VALUES
      (1, 'specification', 'spec', datetime('now')),
      (1, 'execution_plan', 'plan', datetime('now'));
    INSERT INTO ticket_knowledge_revisions (ticket_id, revision, actor, created_at, document)
      VALUES (1, 1, 'user', datetime('now'), '{}');
  `);
  appendTicketEvent(
    db,
    1,
    "ticket.planning_context_delivered",
    { checkout: consumer, branch: "main", head: base },
    "runtime",
  );
  db.prepare("UPDATE workflow_runs SET phase = 'sdd', ticket_id = 1 WHERE id = ?").run(run.id);
  const setPlan = (integration: Parameters<typeof plan>[0]) =>
    db.prepare("UPDATE tickets SET execution_plan = ? WHERE id = 1").run(plan(integration));
  return { root, db, git, consumer, provider, base, providerCommit, config, run, plan, setPlan };
}

test("delivery requires all project and integrated native outcomes on the current candidate", async (t) => {
  const f = fixture(t);
  f.setPlan({ checks: checks.filter((entry) => entry.project !== "plugins/alerting") });
  assert.match(
    checkSddPlan(f.db, f.run.id, f.root).issues.join("\n"),
    /regression.*plugins\/alerting/,
    "integrated-evidence-required",
  );
  const pin = {
    contract: "CT-1",
    ticket_id: 2,
    knowledge_revision_id: 2,
    repository: provider,
    commit: f.providerCommit,
    provider_path: "contract.json",
    consumer_path: projects[0] + "/contract.json",
    mode: "artifact",
  };
  f.db.exec(`
    INSERT INTO tickets (title, type, status, created_at, updated_at) VALUES ('Contract provider', 'task', 'in_review', datetime('now'), datetime('now'));
    INSERT INTO ticket_knowledge_revisions (ticket_id, revision, actor, created_at, document)
      VALUES (2, 1, 'user', datetime('now'), '{}');
    INSERT INTO ticket_revision_links (from_revision_id, to_revision_id, link_type, actor, created_at)
      VALUES (1, 2, 'supported_by', 'user', datetime('now'));
  `);
  const providerRun = openWorkflowRun(f.db, f.config.config_revision);
  const providerPhase = (phase: "deliver" | "tdd") =>
    f.db.prepare("UPDATE workflow_runs SET ticket_id = 2, phase = ? WHERE id = ?").run(phase, providerRun.id);
  providerPhase("deliver");
  const providerSpec = appendWorkflowArtifact(f.db, providerRun.id, "sdd", "spec_artifact", {
    knowledge_revision_id: 2,
  });
  appendWorkflowArtifact(
    f.db,
    providerRun.id,
    "tdd",
    "tdd_report",
    { commit: f.providerCommit, worktree: { repository: provider } },
    ["artifact:" + providerSpec],
  );
  const integration = { checks, external_contracts: [pin] };
  f.setPlan(integration);
  syncPlanSteps(f.db, 1, f.plan(integration));
  assert.equal(checkSddPlan(f.db, f.run.id, f.root).valid, true);
  f.db.prepare("UPDATE ticket_knowledge_revisions SET document = ? WHERE id = 1").run(
    JSON.stringify({
      title: "Job status",
      specification: sourceSpec,
      execution_plan: f.plan(integration),
    }),
  );
  persistTicketApproval(f.db, 1, "user", "Approve scoped plan", new Date().toISOString());
  f.db.exec("UPDATE tickets SET status = 'in_progress' WHERE id = 1");
  f.db.prepare("UPDATE workflow_runs SET phase = 'tdd' WHERE id = ?").run(f.run.id);
  const ticket = ticketWithGuidance(f.db, 1);
  const approval = ticket.events.findLast((event) => event.type === "ticket.approved");
  advanceAgentExecution(f.db, openAgentExecution(f.db, ticket, { event: approval.id, revision: 1 }), "start");
  const worktree = prepareTicketGitWorktree(f.root, consumer, 1, f.run.id, f.base);
  appendWorkflowArtifact(f.db, f.run.id, "sdd", "spec_artifact", {
    plan_revision_id: 2,
    knowledge_revision_id: 1,
    plan_steps: parseParallelPlan(f.plan(integration), layout),
    subprojects: layout,
    integration,
    worktree: {
      checkout: worktree.checkout,
      repository: worktree.repository,
      branch: worktree.branch,
      base_commit: f.base,
    },
  });
  const input = { run_id: f.run.id, expected_revision: 1 };
  for (let wave = 0; wave < 2; wave++) {
    for (const task of prepareParallelTdd(f.db, input, f.root).tasks) {
      const { checkout, step } = task;
      writeFileSync(
        join(f.root, checkout, step.project, "status.test.mjs"),
        `
import {test} from "node:test";
import assert from "node:assert/strict";
import {value} from "./value.mjs";
test("status is ready", () => assert.equal(value, 1, "status-ready"));
`,
      );
      f.git(checkout, "add", ".");
      f.git(checkout, "commit", "-qm", "Red test");
      const red = f.git(checkout, "rev-parse", "HEAD");
      writeFileSync(join(f.root, checkout, step.project, "value.mjs"), "export const value = 1;\n");
      if (step.project === projects[0]) {
        copyFileSync(join(f.root, provider, pin.provider_path), join(f.root, checkout, pin.consumer_path));
      }
      f.git(checkout, "commit", "-qam", "Green change");
      const green = f.git(checkout, "rev-parse", "HEAD");
      await integrateParallelTdd(
        f.db,
        { ...input, step_id: step.step_id, commit: green, snapshots: { red, green } },
        f.root,
      );
    }
  }
  const { verifyIntegratedCandidate } = await import("../../sdd/runtime/execution/ticket-tdd.mjs");
  const run = getWorkflowRun(f.db, f.run.id)!;
  const artifact = currentWorkflowArtifact(f.db, run)!;
  const verify = (head: string, spec = artifact) =>
    verifyIntegratedCandidate(f.db, run, spec, ticketWithGuidance(f.db, 1), f.root, head, AbortSignal.timeout(60_000));
  const candidate = f.git(worktree.checkout, "rev-parse", "HEAD");
  const cli = fileURLToPath(new URL("../../cli/sdd.mjs", import.meta.url));
  const cwd = join(f.root, worktree.checkout);
  const env = { PATH: process.env.PATH, SDD_WORKSPACE: f.root, SDD_DB: join(f.root, "workspace.sqlite") };
  const callCli = (args: string[], override = {}) =>
    spawnSync(process.execPath, ["--no-warnings=ExperimentalWarning", cli, ...args, "--json"], {
      cwd,
      env: { ...env, ...override },
      encoding: "utf8",
      timeout: 120_000,
    });
  const assigned = callCli([
    "ticket",
    "agent-assign",
    "1",
    "--role",
    "review",
    "--query",
    "status",
    "--path",
    projects[0] + "/value.mjs",
    "--scope",
    JSON.stringify(projects),
    "--checkout",
    cwd,
  ]);
  assert.equal(assigned.status, 0, assigned.stderr);
  const token = JSON.parse(assigned.stdout).assignment_token;
  const refresh = callCli(["ticket", "agent-hook", "1", "--event", "step-resume", "--assignment-token", token]);
  assert.equal(refresh.status, 0, refresh.stderr);
  const empty = join(f.root, "integrated.json");
  writeFileSync(empty, "{}\n");
  const replay = callCli(["tdd-check", "--ticket", "1", "--input", empty], {
    SDD_AGENT_TICKET_ID: "1",
    SDD_ASSIGNMENT_TOKEN: token,
  });
  assert.match(replay.stderr, /^$|^\s*$/, "review-assignment-project-scope");
  assert.equal(replay.status, 0, replay.stderr);
  const result = JSON.parse(replay.stdout).integration;
  assert.deepEqual(
    result.checks.map((entry) => entry.id),
    checks.map((entry) => entry.id),
  );
  assert.equal(result.children.length, projects.length);
  assert.equal(result.commit, candidate);
  const invalidChecks = checks.map((entry) =>
    entry.project === "plugins/alerting" ? { ...entry, testIds: ["missing case"] } : entry,
  );
  await assert.rejects(
    () => verify(candidate, { ...artifact, payload: { ...artifact.payload, integration: { checks: invalidChecks } } }),
    /regression-3.*missing_test_cases/,
  );
  const verified = callCli(["ticket", "verify", "1"], {
    SDD_AGENT_TICKET_ID: "1",
    SDD_ASSIGNMENT_TOKEN: token,
  });
  assert.equal(verified.status, 0, verified.stderr);
  assert.equal(JSON.parse(verified.stdout).passed, true);
  const phaseCall = (name: "finishTdd" | "finishDelivery", revision: number) => {
    const file = name === "finishTdd" ? "phase3-tdd.mjs" : "phase4-deliver.mjs";
    const phaseUrl = new URL("../../sdd/runtime/phases/" + file, import.meta.url).href;
    const databaseUrl = new URL("../../sdd/persistence/workspace-database.ts", import.meta.url).href;
    const command = { command_id: name, run_id: f.run.id, expected_revision: revision };
    const code = `
      import { ${name} } from ${JSON.stringify(phaseUrl)};
      import { openWorkspaceDatabase } from ${JSON.stringify(databaseUrl)};
      const db = openWorkspaceDatabase(process.env.SDD_DB);
      try {
        console.log(JSON.stringify(${name}(db, ${JSON.stringify(command)})));
      } catch (error) {
        console.error(error.message);
        process.exitCode = 2;
      } finally {
        db.close();
      }
    `;
    return spawnSync(process.execPath, ["--input-type=module", "-e", code], { cwd, env, encoding: "utf8" });
  };
  providerPhase("tdd");
  const staleCandidate = phaseCall("finishTdd", input.expected_revision);
  assert.equal(staleCandidate.status, 2, "cross-root-provider-stale-at-deliver");
  assert.match(staleCandidate.stderr, /linked provider.*verified commit/);

  providerPhase("deliver");
  const deliver = phaseCall("finishTdd", input.expected_revision);
  assert.equal(deliver.status, 0, deliver.stderr);
  const deliveryRevision = JSON.parse(deliver.stdout).revision;
  const waiting = phaseCall("finishDelivery", deliveryRevision);
  assert.equal(waiting.status, 0, waiting.stderr);
  const { gate } = JSON.parse(waiting.stdout);
  const decide = (decision: "approve" | "reject") =>
    callCli([
      "workflow-gate",
      "--run-id",
      f.run.id,
      "--gate-id",
      String(gate.id),
      "--target-ref",
      gate.target_ref,
      "--decision",
      decision,
    ]);
  providerPhase("tdd");
  const staleReview = decide("approve");
  assert.equal(staleReview.status, 2, "cross-root-provider-stale-at-approval");
  assert.match(staleReview.stderr, /linked provider.*verified commit/);
  const rejected = decide("reject");
  assert.equal(rejected.status, 0, rejected.stderr);
  assert.equal(getWorkflowRun(f.db, f.run.id)?.phase, "tdd");

  f.git(worktree.checkout, "commit", "--allow-empty", "-qm", "Unverified candidate");
  await assert.rejects(() => verify(f.git(worktree.checkout, "rev-parse", "HEAD")), /integrated candidate/i);
});

test("a linked contract dependency must resolve the approved provider revision", async (t) => {
  const f = fixture(t);
  const external = {
    contract: "CT-1",
    ticket_id: 2,
    knowledge_revision_id: 2,
    repository: provider,
    commit: f.providerCommit,
    provider_path: "contract.json",
    consumer_path: projects[0] + "/contract.json",
    mode: "artifact",
  };
  f.setPlan({ checks, external_contracts: [external] });
  assert.match(
    checkSddPlan(f.db, f.run.id, f.root).issues.join("\n"),
    /linked.*CT-1/,
    "cross-repository-contract-revision",
  );
  f.db.exec(`
    INSERT INTO tickets (title, type, status, created_at, updated_at) VALUES ('Provider', 'task', 'in_review', datetime('now'), datetime('now'));
    INSERT INTO ticket_knowledge_revisions (ticket_id, revision, actor, created_at, document)
      VALUES (2, 1, 'user', datetime('now'), '{}');
    INSERT INTO ticket_revision_links (from_revision_id, to_revision_id, link_type, actor, created_at)
      VALUES (1, 2, 'supported_by', 'user', datetime('now'));
  `);
  const providerRun = openWorkflowRun(f.db, f.config.config_revision);
  f.db.prepare("UPDATE workflow_runs SET ticket_id = 2, phase = 'deliver' WHERE id = ?").run(providerRun.id);
  const specId = appendWorkflowArtifact(f.db, providerRun.id, "sdd", "spec_artifact", { knowledge_revision_id: 2 });
  appendWorkflowArtifact(
    f.db,
    providerRun.id,
    "tdd",
    "tdd_report",
    {
      commit: f.providerCommit,
      worktree: { repository: provider },
    },
    ["artifact:" + specId],
  );
  const { currentGraph } = await import("../../tickets/application/context/current-graph.ts");
  assert.equal(currentGraph(f.db, 1).check.state, "clear");
  const validation = checkSddPlan(f.db, f.run.id, f.root);
  assert.deepEqual(validation.issues, [], "cross-root-pinned-link");
  f.setPlan({ checks, external_contracts: [{ ...external, commit: f.base }] });
  assert.match(checkSddPlan(f.db, f.run.id, f.root).issues.join("\n"), /CT-1.*verified.*commit/);
  const { verifyIntegratedCandidate } = await import("../../sdd/runtime/execution/ticket-tdd.mjs");
  const worktree = prepareTicketGitWorktree(f.root, consumer, 1, f.run.id, f.base);
  appendWorkflowArtifact(f.db, f.run.id, "sdd", "spec_artifact", {
    integration: { checks, external_contracts: [external] },
    worktree: { ...worktree, base_commit: f.base },
  });
  const current = getWorkflowRun(f.db, f.run.id)!;
  const spec = currentWorkflowArtifact(f.db, current)!;
  const verify = () =>
    verifyIntegratedCandidate(
      f.db,
      current,
      spec,
      ticketWithGuidance(f.db, 1),
      f.root,
      f.git(worktree.checkout, "rev-parse", "HEAD"),
      AbortSignal.timeout(30_000),
    );
  await assert.rejects(verify, /CT-1 does not resolve the approved provider revision/);
  for (const project of projects)
    writeFileSync(join(f.root, worktree.checkout, project, "value.mjs"), "export const value = 1;\n");
  copyFileSync(join(f.root, provider, "contract.json"), join(f.root, worktree.checkout, external.consumer_path));
  f.git(worktree.checkout, "commit", "-qam", "Resolve approved status schema");
  assert.deepEqual((await verify()).resolvedContracts, [{ contract: "CT-1", commit: f.providerCommit, ticket_id: 2 }]);
});

test("scoped child dispatch rejects unrecorded parent changes", (t) => {
  const f = fixture(t);
  f.setPlan({ checks });
  f.db.exec("UPDATE tickets SET status = 'in_progress' WHERE id = 1");
  f.db.prepare("UPDATE workflow_runs SET phase = 'tdd' WHERE id = ?").run(f.run.id);
  const worktree = prepareTicketGitWorktree(f.root, consumer, 1, f.run.id, f.base);
  appendWorkflowArtifact(f.db, f.run.id, "sdd", "spec_artifact", {
    plan_revision_id: 2,
    knowledge_revision_id: 1,
    plan_steps: parseParallelPlan(f.plan({ checks }), layout),
    subprojects: layout,
    integration: { checks },
    worktree: { ...worktree, base_commit: f.base },
  });
  writeFileSync(join(f.root, worktree.checkout, "integration.test.mjs"), "export {};\n");
  f.git(worktree.checkout, "commit", "-qam", "Bypass task-owned writes");
  let message = "";
  try {
    prepareParallelTdd(f.db, { run_id: f.run.id, expected_revision: 1 }, f.root);
  } catch (error) {
    message = (error as Error).message;
  }
  assert.match(message, /parent candidate.*scoped integration/, "scoped-parent-commit-required");
});

test("approved scoped replan reuses unchanged step evidence", async (t) => {
  const f = fixture(t);
  f.setPlan({ checks });
  f.db.exec("UPDATE tickets SET status = 'in_progress' WHERE id = 1");
  f.db.prepare("UPDATE workflow_runs SET phase = 'tdd' WHERE id = ?").run(f.run.id);
  const worktree = prepareTicketGitWorktree(f.root, consumer, 1, f.run.id, f.base);
  const steps = parseParallelPlan(f.plan({ checks }), layout);
  const payload = {
    spec_revision_id: 1,
    plan_revision_id: 2,
    knowledge_revision_id: 1,
    plan_steps: steps,
    subprojects: layout,
    integration: { checks },
    worktree: { ...worktree, base_commit: f.base },
  };
  const prior = appendWorkflowArtifact(f.db, f.run.id, "sdd", "spec_artifact", payload);
  const input = { run_id: f.run.id, expected_revision: 1 };
  const [task] = prepareParallelTdd(f.db, input, f.root).tasks;
  writeFileSync(
    join(f.root, task.checkout, projects[0], "status.test.mjs"),
    `
import {test} from "node:test";
import assert from "node:assert/strict";
import {value} from "./value.mjs";
test("status is ready", () => assert.equal(value, 1, "status-ready"));
`,
  );
  f.git(task.checkout, "add", ".");
  f.git(task.checkout, "commit", "-qm", "Red test");
  const red = f.git(task.checkout, "rev-parse", "HEAD");
  writeFileSync(join(f.root, task.checkout, projects[0], "value.mjs"), "export const value = 1;\n");
  f.git(task.checkout, "commit", "-qam", "Green change");
  const green = f.git(task.checkout, "rev-parse", "HEAD");
  const receipt = await integrateParallelTdd(
    f.db,
    { ...input, step_id: "P1.", commit: green, snapshots: { red, green } },
    f.root,
  );
  appendTicketEvent(f.db, 1, "ticket.sdd_reopened", { run_id: f.run.id, revision: 2 }, "runtime");
  f.db.exec("UPDATE tickets SET approved_revision_id = 3 WHERE id = 1");
  f.db.prepare("UPDATE workflow_runs SET revision = 3 WHERE id = ?").run(f.run.id);
  appendWorkflowArtifact(f.db, f.run.id, "sdd", "spec_artifact", {
    ...payload,
    plan_revision_id: 3,
    previous_spec_id: prior,
    integration_base: receipt.integrated_commit,
    plan_steps: steps.map((step, index) => (index === 3 ? { ...step, title: "Revise alerts" } : step)),
  });
  const next = prepareParallelTdd(f.db, { ...input, expected_revision: 3 }, f.root).tasks;
  assert.deepEqual(
    next.map((item) => item.step.step_id),
    ["P2.", "P3.", "P4."],
    "reuse-unchanged-scoped-step",
  );
  assert.ok(next.every((item) => item.plan_revision_id === 3 && item.base_commit === receipt.integrated_commit));
});

function featureTaskFixture(t: TestContext, assertion: string, featureSpecification: string) {
  const f = fixture(t);
  const config = f.config.config;
  const stamp = new Date().toISOString();
  f.db.exec(`
    INSERT INTO tickets (id, title, type, status, created_at, updated_at) VALUES
      (2, 'Feature status', 'feature', 'open', datetime('now'), datetime('now'));
    INSERT INTO ticket_knowledge_revisions (id, ticket_id, revision, actor, created_at, document) VALUES
      (2, 2, 1, 'user', datetime('now'), '{}');
    UPDATE tickets SET parent_id = 2 WHERE id = 1;
  `);
  f.db.prepare("UPDATE tickets SET specification = ? WHERE id = 2").run(featureSpecification);
  const plan = f.plan({ checks, tasks: [3, 4] });
  f.db.prepare("UPDATE tickets SET execution_plan = ? WHERE id = 1").run(plan);
  for (const [offset, project] of projects.slice(0, 2).entries()) {
    const id = 3 + offset;
    const metadata = {
      repository: consumer,
      base_commit: f.base,
      feature_revision_id: 2,
      project,
      write_scope: [project],
      rule_ids: ["CON-001"],
      acceptance_ids: ["AC-1"],
      ...(offset ? { consumes: ["CT-1"], depends_on: [3] } : { provides: ["CT-1"] }),
    };
    const taskPlan = [
      "- [ ] Implement status handling",
      "```sdd-task\n" + JSON.stringify(metadata) + "\n```",
      "```sdd-tdd\n" + JSON.stringify(native(project)) + "\n```",
    ].join("\n");
    f.db
      .prepare(
        "INSERT INTO tickets (id, parent_id, title, type, status, execution_plan, created_at, updated_at) VALUES (?, 2, ?, 'task', 'open', ?, ?, ?)",
      )
      .run(id, project, taskPlan, stamp, stamp);
    f.db
      .prepare(
        "INSERT INTO ticket_knowledge_revisions (id, ticket_id, revision, actor, created_at, document) VALUES (?, ?, 1, 'user', ?, '{}')",
      )
      .run(id, id, stamp);
    f.db
      .prepare("INSERT INTO ticket_revisions (ticket_id, kind, content, created_at) VALUES (?, 'execution_plan', ?, ?)")
      .run(id, taskPlan, stamp);
    persistTicketApproval(f.db, id, "user", "Approve task scope", stamp);
  }
  const validation = checkSddPlan(f.db, f.run.id, f.root);
  assert.equal(validation.valid, true, assertion);
  assert.deepEqual(
    validation.tasks?.map((step) => [step.ticket_id, step.project, step.depends_on]),
    [
      [3, "modules/types", []],
      [4, "clients/tool", ["SDD-3"]],
    ],
  );
  return { f, validation };
}

function bindFeatureTasks(t: TestContext, assertion: string, featureSpecification = sourceSpec) {
  const { f, validation } = featureTaskFixture(t, assertion, featureSpecification);
  const worktree = prepareTicketGitWorktree(f.root, consumer, 1, f.run.id, f.base);
  f.db.exec("UPDATE tickets SET status = 'in_progress' WHERE id = 1");
  f.db.prepare("UPDATE workflow_runs SET phase = 'tdd' WHERE id = ?").run(f.run.id);
  appendWorkflowArtifact(f.db, f.run.id, "sdd", "spec_artifact", {
    plan_revision_id: 2,
    knowledge_revision_id: 1,
    plan_steps: validation.tasks,
    subprojects: layout,
    feature: { ticket_id: 2, knowledge_revision_id: 2 },
    integration: { checks, tasks: [3, 4] },
    worktree: { ...worktree, base_commit: f.base },
  });
  const input = { run_id: f.run.id, expected_revision: 1 };
  return { f, input };
}

test("feature workflow history identifies the approved specification revision", (t) => {
  const { f } = featureTaskFixture(t, "feature plan is valid", sourceSpec);
  const stamp = new Date().toISOString();
  const spec = f.db
    .prepare("INSERT INTO ticket_revisions (ticket_id, kind, content, created_at) VALUES (2, 'specification', ?, ?)")
    .run(sourceSpec, stamp);
  const specRevision = Number(spec.lastInsertRowid);
  assert.notEqual(specRevision, 2, "fixture uses distinct specification and knowledge revisions");
  persistTicketApproval(f.db, 1, "user", "Approve integration scope", stamp);
  appendWorkflowArtifact(f.db, f.run.id, "intake", "intake_summary", {
    clarification_decisions: [{ question: "Select scope", answer: "SDD-2", actor: "user", decided_at: stamp }],
  });
  const phase = new URL("../../sdd/runtime/phases/phase2-sdd.mjs", import.meta.url).href;
  const database = new URL("../../sdd/persistence/workspace-database.ts", import.meta.url).href;
  const result = spawnSync(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `
    import { finishSdd } from ${JSON.stringify(phase)};
    import { openWorkspaceDatabase } from ${JSON.stringify(database)};
    const db = openWorkspaceDatabase(process.env.SDD_DB);
    try {
      console.log(JSON.stringify(finishSdd(db, {
        run_id: ${JSON.stringify(f.run.id)}, expected_revision: 1, command_id: "finish-feature-sdd",
      })));
    } finally {
      db.close();
    }
  `,
    ],
    {
      cwd: f.root,
      env: { PATH: process.env.PATH, SDD_WORKSPACE: f.root, SDD_DB: join(f.root, "workspace.sqlite") },
      encoding: "utf8",
    },
  );
  assert.equal(result.status, 0, result.stderr);
  assert.equal(JSON.parse(result.stdout).to_phase, "tdd");
  const run = getWorkflowRun(f.db, f.run.id)!;
  assert.equal(currentWorkflowArtifact(f.db, run)?.payload.spec_revision_id, specRevision);
  const event = ticketWithGuidance(f.db, 2).events.findLast((item) => item.type === "ticket.feature_workflow_bound");
  assert.equal(event?.payload.spec_revision_id, specRevision, "feature-event-spec-revision");
});

test("feature decomposition dispatches one approved task ticket per worktree", (t) => {
  const { f, input } = bindFeatureTasks(t, "task-ticket-dispatch-binding");
  const initial = prepareParallelTdd(f.db, input, f.root).tasks;
  assert.deepEqual(
    initial.map((task) => task.ticket_id),
    [3],
    "task-ticket-dispatch-binding",
  );
  const [task] = initial;
  assert.equal(ticketWithGuidance(f.db, 3).status, "in_progress");
  assert.equal(task.step.step_id, "SDD-3");
  assert.match(task.execution_plan, /Implement status handling/);
});

test("a prepared child receives only its approved feature criteria and contracts", (t) => {
  const spec = sourceSpec.replace(
    "## Constraints",
    `- AC-2 (SCN-2, CT-2): Unrelated account settings.
## Contracts
- CT-1: A status response contains a state.
- CT-2: An account setting contains a theme.
## Constraints`,
  );
  const { f, input } = bindFeatureTasks(t, "scoped-child-context", spec);
  const [task] = prepareParallelTdd(f.db, input, f.root).tasks;
  assert.deepEqual(
    task.feature_context,
    {
      ticket_id: 2,
      knowledge_revision_id: 2,
      acceptance: ["AC-1 (SCN-1, CT-1): All consumers display ready."],
      contracts: ["CT-1: A status response contains a state."],
    },
    "scoped-child-context",
  );
  assert.doesNotMatch(JSON.stringify(task), /Unrelated account settings|account setting contains/);
  const hook = (header: string) =>
    spawnSync(
      process.execPath,
      [fileURLToPath(new URL("../../cli/sdd.mjs", import.meta.url)), "agent-hooks", "dispatch", "--harness", "codex"],
      {
        cwd: f.root,
        env: {
          PATH: process.env.PATH,
          SDD_WORKSPACE: f.root,
          SDD_DB: join(f.root, "workspace.sqlite"),
          SDD_AGENT_WORKFLOW: "work",
        },
        encoding: "utf8",
        input: JSON.stringify({
          hook_event_name: "UserPromptSubmit",
          session_id: "scoped-child-prompt",
          cwd: f.root,
          prompt: header + "\nUse checkout " + task.checkout,
        }),
      },
    );
  const header = "SDD task assignment: " + task.agent_id + " " + task.branch;
  const received = hook(header);
  assert.equal(received.status, 0, received.stderr);
  const context = JSON.parse(JSON.parse(received.stdout).hookSpecificOutput.additionalContext);
  assert.equal(context.assignment?.step.step_id, task.step.step_id, "native-child-prompt-isolation");
  assert.equal(task.prompt_header, header);
  assert.deepEqual(context.assignment.feature_context, task.feature_context);
  assert.doesNotMatch(JSON.stringify(context), /Unrelated account settings|account setting contains|plan_steps/);
  assert.notEqual(hook("SDD task assignment: " + input.run_id + ":SDD-404").status, 0);
  assert.notEqual(hook(header + "-stale-branch").status, 0);
  f.db.prepare("UPDATE workflow_runs SET phase = 'sdd' WHERE id = ?").run(f.run.id);
  assert.notEqual(hook(header).status, 0);
});

test("native hooks authorize only the current prepared child scope", (t) => {
  const { f, input } = bindFeatureTasks(t, "native-child-scope");
  const [child] = prepareParallelTdd(f.db, input, f.root).tasks;
  const checkout = join(f.root, child.checkout);
  const other = openWorkflowRun(f.db, f.config.config_revision);
  associateWorkflowSession(f.db, { harness: "codex", id: "feature-child-native" }, other.id);
  const cli = fileURLToPath(new URL("../../cli/sdd.mjs", import.meta.url));
  const hook = (tool_name: string, tool_input: object, cwd = checkout) => {
    const result = spawnSync(process.execPath, [cli, "agent-hooks", "dispatch", "--harness", "codex"], {
      cwd: f.root,
      env: {
        PATH: process.env.PATH,
        SDD_WORKSPACE: f.root,
        SDD_DB: join(f.root, "workspace.sqlite"),
        SDD_AGENT_WORKFLOW: "work",
      },
      input: JSON.stringify({
        hook_event_name: "PreToolUse",
        session_id: "feature-child-native",
        tool_use_id: "hook-" + tool_name,
        cwd,
        tool_name,
        tool_input,
      }),
      encoding: "utf8",
    });
    assert.equal(result.status, 0, result.stderr);
    return JSON.parse(result.stdout).hookSpecificOutput;
  };
  const inScope = "modules/types/status.test.mjs";
  const sibling = "clients/tool/status.test.mjs";
  const edit = (path: string) => hook("Write", { file_path: path });
  assert.notEqual(edit(inScope)?.permissionDecision, "deny", "prepared-child-phase-routing");
  assert.notEqual(
    hook("exec_command", { cmd: "node --test" })?.permissionDecision,
    "deny",
    "prepared-child-native-test-routing",
  );
  assert.match(edit(sibling)?.permissionDecisionReason, /outside.*scope/i);
  assert.match(
    hook("Write", { file_path: inScope }, join(f.root, consumer))?.permissionDecisionReason,
    /not permitted during intake/,
  );

  writeFileSync(join(checkout, inScope), "import './value.mjs';\n");
  f.git(child.checkout, "add", "--", inScope);
  assert.notEqual(hook("exec_command", { cmd: 'git commit -m "Red"' })?.permissionDecision, "deny");
  writeFileSync(join(checkout, sibling), "import './value.mjs';\n");
  f.git(child.checkout, "add", "--", sibling);
  assert.match(hook("exec_command", { cmd: 'git commit -m "Red"' })?.permissionDecisionReason, /outside.*scope/i);

  f.db.prepare("UPDATE workflow_runs SET phase = 'sdd' WHERE id = ?").run(f.run.id);
  assert.match(edit(inScope)?.permissionDecisionReason, /current TDD phase/i);
});

test("dependent task tickets wait for verified integration", async (t) => {
  const { f, input } = bindFeatureTasks(t, "task-ticket-prerequisite-evidence");
  const [task] = prepareParallelTdd(f.db, input, f.root).tasks;
  writeFileSync(
    join(f.root, task.checkout, task.step.project, "status.test.mjs"),
    `
import {test} from "node:test";
import assert from "node:assert/strict";
import {value} from "./value.mjs";
test("status is ready", () => assert.equal(value, 1, "status-ready"));
`,
  );
  f.git(task.checkout, "add", ".");
  f.git(task.checkout, "commit", "-qm", "Red test");
  const red = f.git(task.checkout, "rev-parse", "HEAD");
  writeFileSync(join(f.root, task.checkout, task.step.project, "value.mjs"), "export const value = 1;\n");
  f.git(task.checkout, "commit", "-qam", "Green change");
  const green = f.git(task.checkout, "rev-parse", "HEAD");
  await assert.rejects(
    async () => integrateParallelTdd(f.db, { ...input, step_id: "SDD-3", commit: green }, f.root),
    /snapshots/,
  );
  assert.deepEqual(
    prepareParallelTdd(f.db, input, f.root).tasks.map((item) => item.ticket_id),
    [3],
  );
  const receipt = await integrateParallelTdd(
    f.db,
    { ...input, step_id: "SDD-3", commit: green, snapshots: { red, green } },
    f.root,
  );
  const child = ticketWithGuidance(f.db, 3);
  assert.equal(child.status, "ready_to_deliver");
  assert.ok(
    child.events.some(
      (event) => event.type === "ticket.child_integrated" && event.payload.evidence_id === receipt.evidence_id,
    ),
  );
  const next = prepareParallelTdd(f.db, input, f.root).tasks;
  assert.deepEqual(
    next.map((item) => item.ticket_id),
    [4],
  );
  assert.deepEqual(next[0].contract_sources, [{ step_id: "SDD-3", commit: green, contracts: ["CT-1"] }]);
});

test("a consumer task resolves the approved contract from the provider Git root", async (t) => {
  const f = fixture(t);
  const { externalContractIssues } = await import("../../tickets/application/managed-ticket-plan.mjs");
  const pin = {
    contract: "CT-1",
    repository: provider,
    ticket_id: 2,
    knowledge_revision_id: 2,
    commit: f.providerCommit,
    provider_path: "contract.json",
    consumer_path: projects[0] + "/contract.json",
    mode: "artifact",
  };
  f.db.exec(`
    INSERT INTO tickets (title, type, status, created_at, updated_at) VALUES
      ('Producer task', 'task', 'ready_to_deliver', datetime('now'), datetime('now')),
      ('Provider integration', 'task', 'in_review', datetime('now'), datetime('now'));
    INSERT INTO ticket_knowledge_revisions (ticket_id, revision, actor, created_at, document) VALUES
      (2, 1, 'user', datetime('now'), '{}'), (3, 1, 'user', datetime('now'), '{}');
    INSERT INTO ticket_revision_links (from_revision_id, to_revision_id, link_type, actor, created_at)
      VALUES (2, 1, 'blocks', 'user', datetime('now'));
  `);
  const providerRun = openWorkflowRun(f.db, f.config.config_revision);
  f.db.prepare("UPDATE workflow_runs SET ticket_id = 3, phase = 'deliver' WHERE id = ?").run(providerRun.id);
  const specId = appendWorkflowArtifact(f.db, providerRun.id, "sdd", "spec_artifact", {
    knowledge_revision_id: 3,
    plan_steps: [{ ticket_id: 2, knowledge_revision_id: 2 }],
  });
  appendWorkflowArtifact(
    f.db,
    providerRun.id,
    "tdd",
    "tdd_report",
    {
      commit: f.providerCommit,
      worktree: { repository: provider },
      task_ids: [2],
    },
    ["artifact:" + specId],
  );
  const ticket = ticketWithGuidance(f.db, 1);
  const source = ["source"];
  assert.deepEqual(
    externalContractIssues(f.db, ticket, consumer, source, [pin], f.root),
    [],
    "task-ticket-provider-revision",
  );
  assert.match(
    externalContractIssues(f.db, ticket, consumer, source, [{ ...pin, commit: f.base }], f.root).join("\n"),
    /verified commit/,
  );
});

test("a consumer assignment waits when its approved external provider reopens TDD", (t) => {
  const { f, input } = bindFeatureTasks(t, "task-ticket-prerequisite-evidence");
  const run = getWorkflowRun(f.db, f.run.id)!;
  const spec = currentWorkflowArtifact(f.db, run)!;
  const [task] = spec.payload.plan_steps;
  const pin = {
    contract: "CT-1",
    repository: provider,
    ticket_id: 4,
    knowledge_revision_id: 4,
    commit: f.providerCommit,
    provider_path: "contract.json",
    consumer_path: projects[0] + "/contract.json",
    mode: "artifact",
  };
  f.db.exec(`
    INSERT INTO ticket_revision_links (from_revision_id, to_revision_id, link_type, actor, created_at)
      VALUES (4, 3, 'blocks', 'user', datetime('now'));
  `);
  const providerRun = openWorkflowRun(f.db, f.config.config_revision);
  f.db.prepare("UPDATE workflow_runs SET ticket_id = 4, phase = 'tdd' WHERE id = ?").run(providerRun.id);
  appendWorkflowArtifact(f.db, f.run.id, "sdd", "spec_artifact", {
    ...spec.payload,
    plan_steps: [{ ...task, provides: [], consumes: ["CT-1"] }],
    integration: { checks, tasks: [3], external_contracts: [pin] },
  });
  const result = prepareParallelTdd(f.db, input, f.root);
  assert.deepEqual(result.tasks, [], "task-ticket-external-provider-stale");
  assert.match(JSON.stringify(result.blocked), /linked provider's verified commit/);
});
