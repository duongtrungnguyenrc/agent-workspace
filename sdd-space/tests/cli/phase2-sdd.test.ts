import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { randomUUID } from "node:crypto";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { compactSpecArtifact, parseParallelPlan } from "../../sdd/runtime/phases/phase2-sdd.mjs";
import { openWorkspaceDatabase } from "../../sdd/persistence/workspace-database.ts";
import { managedPlanIssues } from "../../tickets/application/managed-ticket-plan.mjs";

for (const [review, deliveryReview, rejectReview] of [
  [true, true, false],
  [false, true, false],
  [false, false, false],
  [false, true, true],
]) {
  test(`managed SDD and Deliver gates use workspace policy (SDD ${review}, Deliver ${deliveryReview}, reject ${rejectReview})`, async (t) => {
    const workspace = mkdtempSync(join(tmpdir(), "sdd-plan-review-"));
    const client = new Client({ name: "sdd-review", version: "1" });
    t.after(async () => {
      await client.close();
      rmSync(workspace, { recursive: true, force: true });
    });
    const dbPath = join(workspace, "test.sqlite");
    const env = { PATH: process.env.PATH, SDD_WORKSPACE: workspace, SDD_DB: dbPath };
    const source = join(workspace, "source/inventory");
    mkdirSync(source, { recursive: true });
    writeFileSync(join(source, "stock.js"), "export const stock = 4;\n");
    writeFileSync(
      join(source, "reporter.mjs"),
      `export default async function* (events) {
  const cases = [];
  for await (const { type, data } of events) {
    if (data.nesting !== 0 || data.name !== "stock is capped") continue;
    if (type === "test:pass") cases.push({ id: data.name, outcome: data.skip ? "skipped" : "passed" });
    if (type === "test:fail") {
      const cause = data.details.error.cause;
      const assertion = cause?.code === "ERR_ASSERTION";
      cases.push({ id: data.name, outcome: "failed", failure: assertion ? "assertion" : "runner",
        ...(assertion && { assertionId: cause.message.split("\\n")[0] }) });
    }
  }
  yield JSON.stringify({ cases });
}`,
    );
    const git = (...args: string[]) =>
      execFileSync(
        "git",
        ["-c", "user.name=Test", "-c", "user.email=test@example.org", "-c", "commit.gpgSign=false", ...args],
        { cwd: source, encoding: "utf8" },
      ).trim();
    git("init", "-q");
    git("add", "stock.js", "reporter.mjs");
    git("commit", "-qm", "base");
    const base = git("rev-parse", "HEAD");
    writeFileSync(
      join(workspace, "sdd.workspace.json"),
      JSON.stringify({
        version: 1,
        sources: ["source/inventory"],
        delivery: { command: [process.execPath, join(workspace, "delivery-provider.mjs")] },
        approvals: { sdd_review: review, local_review: deliveryReview, pr_review: deliveryReview },
      }),
    );
    const deliveryAdapter = join(workspace, "delivery-provider.mjs");
    const providerLog = join(workspace, "provider.log");
    writeFileSync(
      deliveryAdapter,
      `import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
const input = JSON.parse(readFileSync(0, "utf8"));
appendFileSync(${JSON.stringify(providerLog)}, input.operation + "\\n");
if (input.operation === "merge_pr" && !existsSync(${JSON.stringify(providerLog)} + ".merged")) {
  writeFileSync(${JSON.stringify(providerLog)} + ".merged", input.commit);
  process.exit(1);
}
console.log(JSON.stringify({
  id: "inventory-1", url: "https://local.example/pulls/1", head: input.commit,
  state: input.operation === "merge_pr" ? "merged" : "open",
  ...(input.operation === "merge_pr" && { merge_commit: input.commit }),
}));
`,
    );
    const cli = fileURLToPath(new URL("../../cli/sdd.mjs", import.meta.url));
    const runCli = (...args: string[]) =>
      JSON.parse(
        execFileSync(process.execPath, ["--no-warnings=ExperimentalWarning", cli, ...args, "--json"], {
          cwd: workspace,
          env,
          encoding: "utf8",
        }),
      );
    const command = [process.execPath, "--test", "--test-reporter=./reporter.mjs", "stock.test.mjs"];
    const plan =
      `# Execution Plan

## Planning revision

| Repository | Inspected branch | Full commit hash | Relevant local changes |
| --- | --- | --- | --- |
| source/inventory | ${git("branch", "--show-current")} | ${base} | Clean |

Dependencies: None.

## Scenario and contract coverage

| Scenario | Acceptance criteria | Contracts | Checklist step | Verification |
| --- | --- | --- | --- | --- |
| SCN-001 | AC-1 | CT-001 | P1 | TDD-01 |

## inventory

- [ ] P1 Verify inventory
  - acceptance_ids: AC-1
  - write_scope: stock.js, stock.test.mjs
  - depends_on:
  - Cases: TDD-01 stock is capped.
  - Verify: Replay stock-capacity and run the native inventory regression.

## Native TDD input

\`\`\`sdd-tdd
` +
      JSON.stringify({
        criterionId: "AC-1",
        testId: "stock is capped",
        expectedRedAssertion: "stock-capacity",
        testFiles: ["stock.test.mjs", "reporter.mjs"],
        command,
      }) +
      "\n```";
    const connect = () =>
      client.connect(
        new StdioClientTransport({
          command: process.execPath,
          args: [fileURLToPath(new URL("../../sdd/mcp.mjs", import.meta.url)), "--workspace"],
          cwd: workspace,
          env: { ...env, SDD_AGENT_WORKFLOW: "work" },
        }),
      );
    await connect();
    const prompt = (request: string) =>
      JSON.parse(
        JSON.parse(
          execFileSync(
            process.execPath,
            ["--no-warnings=ExperimentalWarning", cli, "agent-hooks", "dispatch", "--harness", "codex"],
            {
              cwd: workspace,
              env: { ...env, SDD_AGENT_WORKFLOW: "work" },
              encoding: "utf8",
              input: JSON.stringify({
                hook_event_name: "UserPromptSubmit",
                session_id: "delivery-intake",
                prompt: request,
              }),
            },
          ),
        ).hookSpecificOutput.additionalContext,
      );
    const intake = prompt("Implement and deliver inventory limits");
    const run = { id: intake.run_id };
    assert.equal(prompt(`Resume ${run.id}`).run_id, run.id);
    const call = async (name: string, args: Record<string, unknown>) => {
      const response = await client.callTool({ name, arguments: args });
      assert.equal(response.isError, undefined, response.content[0].text);
      return JSON.parse(response.content[0].text);
    };
    await call("query_engine_state", { run_id: run.id });
    await call("query_knowledge_graph", { run_id: run.id, query: "Inventory limits", view: "current" });
    await call("read_code_mcp", { run_id: run.id, path: "source/inventory/stock.js" });
    const scope = runCli("agent-intake", "confirm", intake.intake_id, "standalone");
    const intakeDone = await call("workflow_run_transition", {
      run_id: run.id,
      expected_revision: 1,
      command_id: "intake",
    });
    assert.equal(intakeDone.to_phase, "sdd");
    const ticket = await call("ticket_create", { run_id: run.id, type: "task", title: "Inventory limits" });
    const planningContext = () =>
      runCli(
        "ticket",
        "agent-context",
        String(ticket.id),
        "--role",
        "planning",
        "--query",
        "Inventory limits",
        "--path",
        "stock.js",
        "--checkout",
        "source/inventory",
      );
    planningContext();
    const specification = `# Implementation Task

## Product Context
- Scenarios: SCN-001 Inventory reaches the upper bound.
- Contracts: CT-001 Inventory must stay in range.

## Objective
Enforce inventory limits.

## Acceptance Criteria
- AC-1 (SCN-001, CT-001): Given inventory reaches the limit, when stock is read, then it returns at most 3.

## Constraints
The stock export stays compatible.

## Out of Scope
Changing inventory persistence.
`;
    await call("ticket_update", { id: ticket.id, specification });
    planningContext();
    await call("ticket_update", {
      id: ticket.id,
      execution_plan: review ? plan.split("## Native TDD input")[0] : plan,
      revision_reason: "Define the verification steps",
    });
    planningContext();
    const advance = async () => {
      const response = await client.callTool({
        name: "workflow_run_transition",
        arguments: {
          run_id: run.id,
          expected_revision: 2,
          command_id: "sdd",
        },
      });
      assert.equal(response.isError, undefined, response.content[0].text);
      return JSON.parse(response.content[0].text);
    };
    if (review) {
      const invalid = await call("workflow_plan_validate", { run_id: run.id });
      assert.equal(invalid.valid, false);
      assert.match(JSON.stringify(invalid.issues), /sdd-tdd/);
      assert.throws(() => runCli("ticket", "approve", String(ticket.id)), /sdd-tdd/);
      const deniedTransition = await client.callTool({
        name: "workflow_run_transition",
        arguments: { run_id: run.id, expected_revision: 2, command_id: "missing-tdd" },
      });
      assert.equal(deniedTransition.isError, true);
      assert.match(deniedTransition.content[0].text, /sdd-tdd/);
      planningContext();
      await call("ticket_update", {
        id: ticket.id,
        execution_plan: plan,
        revision_reason: "Add exact native inputs",
      });
      planningContext();
      const waiting = await advance();
      assert.equal(waiting.gate.state, "waiting");
      assert.deepEqual(await advance(), waiting);
      const checkpoint = await client.callTool({ name: "workflow_run_get", arguments: { run_id: run.id } });
      assert.deepEqual(JSON.parse(checkpoint.content[0].text).gate, waiting.gate);
      planningContext();
      runCli("ticket", "approve", String(ticket.id));
      planningContext();
      runCli(
        "ticket",
        "update",
        String(ticket.id),
        "--execution-plan",
        plan.replace("Verify inventory", "Verify changed inventory"),
        "--revision-reason",
        "Expanded the required verification",
      );
      const changed = await client.callTool({ name: "workflow_run_get", arguments: { run_id: run.id } });
      assert.equal(JSON.parse(changed.content[0].text).gate, undefined, "The old gate must stop appearing immediately");
      planningContext();
      const revised = await advance();
      assert.equal(revised.gate.state, "waiting");
      assert.notEqual(revised.gate.target_ref, waiting.gate.target_ref);
      runCli("ticket", "request-changes", String(ticket.id), "--comment", "Confirm the inventory bound");
      planningContext();
      assert.equal((await advance()).gate.state, "rejected");
      planningContext();
      runCli("ticket", "approve", String(ticket.id));
      planningContext();
    }
    writeFileSync(join(source, "stock.js"), "export const stock = 9;\n");
    const denied = await client.callTool({
      name: "workflow_run_transition",
      arguments: {
        run_id: run.id,
        expected_revision: 2,
        command_id: "sdd",
      },
    });
    assert.equal(denied.isError, true);
    assert.match(denied.content[0].text, /tracked source changed|planned ticket worktree/i);
    const unchanged = await client.callTool({ name: "workflow_run_get", arguments: { run_id: run.id } });
    assert.equal(JSON.parse(unchanged.content[0].text).phase, "sdd");
    assert.notEqual(runCli("ticket", "get", String(ticket.id)).status, "in_progress");
    git("restore", "stock.js");
    const receipt = await advance();
    assert.equal(receipt.to_phase, "tdd");
    const worktree = join(workspace, "source/.worktrees", "SDD-" + ticket.id, "inventory");
    assert.equal(existsSync(join(worktree, "stock.js")), true, "tdd-enter-worktree-not-provisioned");
    assert.equal(git("-C", worktree, "rev-parse", "HEAD"), base);
    const started = runCli("ticket", "get", String(ticket.id));
    assert.equal(started.status, "in_progress");
    assert.equal(started.events.filter((event) => event.type === "ticket.implementation_started").length, 1);
    assert.equal(
      started.events.findLast((event) => event.type === "ticket.approved").actor,
      review ? "user" : "runtime",
    );
    assert.throws(
      () =>
        runCli(
          "ticket",
          "agent-assign",
          String(ticket.id),
          "--query",
          "Inventory limits",
          "--path",
          "stock.js",
          "--role",
          "implementation",
          "--checkout",
          source,
        ),
      /provisioned ticket worktree/,
    );
    let assignment = runCli(
      "ticket",
      "agent-assign",
      String(ticket.id),
      "--query",
      "Inventory limits",
      "--path",
      "stock.js",
      "--role",
      "implementation",
      "--checkout",
      worktree,
    );
    const checkpoint = runCli(
      "ticket",
      "agent-hook",
      String(ticket.id),
      "--event",
      "step-start",
      "--assignment-token",
      assignment.assignment_token,
    );
    assert.equal(
      checkpoint.next_action,
      "implement",
      "The native assignment must see the implementation already started",
    );
    const early = await client.callTool({
      name: "workflow_run_transition",
      arguments: {
        run_id: run.id,
        expected_revision: 3,
        command_id: "unverified-delivery",
      },
    });
    assert.equal(early.isError, true);
    assert.match(early.content[0].text, /Complete all TDD plan steps/);
    assert.deepEqual(await advance(), receipt);
    let tddRevision = 3;
    if (review || !deliveryReview) {
      git("-C", worktree, "commit", "--allow-empty", "-qm", "Existing implementation checkpoint");
      const candidate = git("-C", worktree, "rev-parse", "HEAD");
      const replanInput = {
        run_id: run.id,
        expected_revision: 3,
        command_id: "replan",
        reason: "Native scope changed",
      };
      const stale = await client.callTool({
        name: "workflow_run_reopen_sdd",
        arguments: { ...replanInput, expected_revision: 2 },
      });
      assert.equal(stale.isError, true);
      assert.match(stale.content[0].text, /stale/);
      const replan = review
        ? await call("workflow_run_reopen_sdd", replanInput)
        : runCli(
            "workflow-reopen-sdd",
            "--run-id",
            run.id,
            "--expected-revision",
            "3",
            "--command-id",
            replanInput.command_id,
            "--reason",
            replanInput.reason,
          );
      assert.equal(replan.to_phase, "sdd");
      assert.deepEqual(await call("workflow_run_reopen_sdd", replanInput), replan);
      const conflict = await client.callTool({
        name: "workflow_run_reopen_sdd",
        arguments: { ...replanInput, reason: "Different operation" },
      });
      assert.equal(conflict.isError, true);
      const reopened = await call("workflow_run_get", { run_id: run.id });
      assert.equal(reopened.replan.reason, replanInput.reason);
      if (review) {
        const scope = runCli(
          "workflow-scope-confirm",
          "--run-id",
          run.id,
          "--expected-revision",
          String(replan.revision),
          "--scope",
          "standalone",
        );
        assert.equal(scope.scope, "standalone");
      }
      assert.equal(runCli("ticket", "get", String(ticket.id)).user_reviewed, false);
      assert.throws(
        () =>
          runCli(
            "ticket",
            "agent-hook",
            String(ticket.id),
            "--event",
            "step-resume",
            "--assignment-token",
            assignment.assignment_token,
          ),
        /approval|assignment/i,
      );
      planningContext();
      await call("ticket_update", {
        id: ticket.id,
        execution_plan: plan,
        revision_reason: "Revise the native scope",
      });
      planningContext();
      const reenter = { run_id: run.id, expected_revision: replan.revision, command_id: "reenter" };
      if (review) {
        assert.equal((await call("workflow_run_transition", reenter)).gate.state, "waiting");
        runCli("ticket", "approve", String(ticket.id));
        planningContext();
      }
      const resumed = await call("workflow_run_transition", reenter);
      assert.equal(resumed.to_phase, "tdd");
      tddRevision = resumed.revision;
      assert.equal(git("-C", worktree, "rev-parse", "HEAD"), candidate);
      assert.throws(
        () =>
          runCli(
            "ticket",
            "agent-hook",
            String(ticket.id),
            "--event",
            "step-resume",
            "--assignment-token",
            assignment.assignment_token,
          ),
        /approval|assignment/i,
      );
      assignment = runCli(
        "ticket",
        "agent-assign",
        String(ticket.id),
        "--query",
        "Inventory limits",
        "--path",
        "stock.js",
        "--role",
        "implementation",
        "--checkout",
        worktree,
      );
    }
    if (!review) {
      const atWorktree = (...args: string[]) => git("-C", worktree, ...args);
      writeFileSync(
        join(worktree, "stock.test.mjs"),
        `import assert from "node:assert/strict";
import { test } from "node:test";
import { stock } from "./stock.js";
test("stock is capped", () => assert.equal(stock, 3, "stock-capacity"));
`,
      );
      atWorktree("add", "stock.test.mjs");
      atWorktree("commit", "-qm", "Red");
      const red = join(workspace, "red");
      atWorktree("worktree", "add", "--detach", red, "HEAD");
      const reviewerArgs = [
        "ticket",
        "agent-assign",
        String(ticket.id),
        "--query",
        "Inventory limits",
        "--path",
        "stock.js",
        "--scope",
        '["stock.js","stock.test.mjs"]',
        "--role",
        "review",
        "--checkout",
        worktree,
      ];
      assert.throws(
        () => runCli(...reviewerArgs, "--command", JSON.stringify([process.execPath, "--version"])),
        /approved plan's verifier/,
      );
      const reviewAssignment = runCli(...reviewerArgs);
      const reviewCli = (...args: string[]) =>
        JSON.parse(
          execFileSync(process.execPath, ["--no-warnings=ExperimentalWarning", cli, ...args, "--json"], {
            cwd: worktree,
            env: {
              ...env,
              SDD_AGENT_TICKET_ID: String(ticket.id),
              SDD_ASSIGNMENT_TOKEN: reviewAssignment.assignment_token,
            },
            encoding: "utf8",
          }),
        );
      const resume = (token: string) =>
        runCli("ticket", "agent-hook", String(ticket.id), "--event", "step-resume", "--assignment-token", token);
      resume(reviewAssignment.assignment_token);
      const redResult = reviewCli("tdd-check", "--ticket", String(ticket.id), "--phase", "red");
      assert.equal(redResult.run.report.cases[0].assertionId, "stock-capacity");
      const native = (hook_event_name: string, fields: object = {}) =>
        JSON.parse(
          execFileSync(
            process.execPath,
            ["--no-warnings=ExperimentalWarning", cli, "agent-hooks", "dispatch", "--harness", "codex"],
            {
              cwd: worktree,
              env: {
                ...env,
                SDD_AGENT_TICKET_ID: String(ticket.id),
                SDD_ASSIGNMENT_TOKEN: assignment.assignment_token,
              },
              input: JSON.stringify({ hook_event_name, cwd: worktree, session_id: "managed-inventory", ...fields }),
              encoding: "utf8",
            },
          ),
        );
      native("SessionStart", { source: "startup" });
      const edit = {
        tool_name: "edit_file",
        tool_use_id: "edit-stock",
        tool_input: { file_path: join(worktree, "stock.js") },
      };
      const beforeEdit = native("PreToolUse", edit);
      assert.notEqual(beforeEdit.hookSpecificOutput?.permissionDecision, "deny", JSON.stringify(beforeEdit));
      writeFileSync(join(worktree, "stock.js"), "export const stock = 3;\n");
      native("PostToolUse", edit);
      native("PostToolUse", edit);
      const observed = runCli("ticket", "get", String(ticket.id));
      assert.equal(observed.plan_steps[0].status, "in_progress", "native-step-start-missing");
      assert.equal(
        observed.events.filter(
          (event) => event.type === "ticket.tdd_progress" && event.payload.tool_call_id === "edit-stock",
        ).length,
        1,
      );
      atWorktree("commit", "-qam", "Green");
      const green = join(workspace, "green");
      atWorktree("worktree", "add", "--detach", green, "HEAD");
      writeFileSync(join(worktree, "stock.js"), "const limit = 3;\nexport const stock = limit;\n");
      atWorktree("commit", "-qam", "Refactor");
      resume(assignment.assignment_token);
      runCli(
        "ticket",
        "progress-log",
        String(ticket.id),
        "--step",
        "1",
        "--step-status",
        "completed",
        "--description",
        "Verified inventory test",
        "--assignment-token",
        assignment.assignment_token,
      );
      resume(reviewAssignment.assignment_token);
      const cycle = reviewCli("tdd-check", "--ticket", String(ticket.id), "--red", red, "--green", green);
      assert.equal(cycle.valid, true);
      const verification = reviewCli("ticket", "verify", String(ticket.id));
      assert.equal(verification.passed, true);
      const deliver = () =>
        client.callTool({
          name: "workflow_run_transition",
          arguments: {
            run_id: run.id,
            expected_revision: tddRevision,
            command_id: "delivery",
          },
        });
      writeFileSync(join(worktree, "stock.js"), "export const stock = 9;\n");
      const dirty = await deliver();
      assert.equal(dirty.isError, true);
      assert.match(dirty.content[0].text, /clean, provisioned ticket worktree/);
      atWorktree("restore", "stock.js");
      const promoted = await deliver();
      assert.equal(promoted.isError, undefined, promoted.content[0].text);
      assert.equal(JSON.parse(promoted.content[0].text).to_phase, "deliver");
      const publish = (command_id = "publish") =>
        client.callTool({
          name: "workflow_run_transition",
          arguments: {
            run_id: run.id,
            expected_revision: tddRevision + 1,
            command_id,
          },
        });
      assert.throws(() => runCli("ticket", "close", String(ticket.id)), /confirmed merge/);
      if (deliveryReview) {
        const waiting = await publish();
        assert.equal(waiting.isError, undefined, "deliver-local-gate-not-enforced: " + waiting.content[0].text);
        const localGate = JSON.parse(waiting.content[0].text).gate;
        assert.equal(localGate.name, "local_review");
        assert.equal(localGate.state, "waiting");
        assert.equal(existsSync(providerLog), false);
        const decide = (gate: { id: number; target_ref: string }, decision = "approve") =>
          runCli(
            "workflow-gate",
            "--run-id",
            run.id,
            "--gate-id",
            String(gate.id),
            "--target-ref",
            gate.target_ref,
            "--decision",
            decision,
          );
        assert.throws(() => decide({ ...localGate, target_ref: base }), /stale/);
        decide(localGate);
        const published = await publish();
        assert.equal(published.isError, undefined, published.content[0].text);
        const prGate = JSON.parse(published.content[0].text).gate;
        assert.equal(prGate.name, "pr_review");
        assert.equal(prGate.state, "waiting");
        assert.equal(runCli("ticket", "get", String(ticket.id)).status, "in_review");
        if (rejectReview) {
          decide(prGate, "reject");
          const reopened = await client.callTool({ name: "workflow_run_get", arguments: { run_id: run.id } });
          assert.equal(JSON.parse(reopened.content[0].text).phase, "tdd", "rejected-delivery-rework-missing");
          const reworkTicket = runCli("ticket", "get", String(ticket.id));
          assert.equal(reworkTicket.status, "in_progress");
          assert.equal(reworkTicket.verification_event_id, null);
          assert.equal(reworkTicket.plan_steps[0].status, "pending");
          assert.equal(existsSync(worktree), true);
          return;
        }
        decide(prGate);
      }
      const failedMerge = await publish("merge");
      assert.equal(failedMerge.isError, true);
      assert.match(failedMerge.content[0].text, /retry using the same run/i);
      assert.equal(runCli("ticket", "get", String(ticket.id)).status, "in_review");
      await client.close();
      await connect();
      const merged = await publish("merge");
      assert.equal(merged.isError, undefined, merged.content[0].text);
      const completed = JSON.parse(merged.content[0].text);
      assert.equal(completed.to_phase, "completed");
      assert.equal(completed.report.pull_request.state, "merged");
      assert.equal(completed.report.worktree_removed, true);
      assert.deepEqual(await publish("merge"), merged);
      assert.equal(runCli("ticket", "get", String(ticket.id)).status, "closed");
      assert.equal(existsSync(worktree), false);
      const events = runCli("ticket", "get", String(ticket.id)).events;
      assert.equal(events.filter((event) => event.type === "ticket.delivery_pr_published").length, 1);
      assert.equal(events.filter((event) => event.type === "ticket.delivery_pr_merged").length, 1);
    }
    const state = openWorkspaceDatabase(dbPath);
    try {
      assert.equal(
        state
          .prepare(
            "SELECT state FROM workflow_run_gates WHERE run_id = ? AND gate_name = 'sdd_review' ORDER BY id DESC LIMIT 1",
          )
          .get(run.id)?.state,
        review ? "approved" : "skipped_by_config",
      );
      const row = state
        .prepare("SELECT payload_json FROM workflow_run_artifacts WHERE kind = 'spec_artifact' AND run_id = ?")
        .get(run.id);
      assert.equal(JSON.parse(String(row?.payload_json)).ticket_id, ticket.id);
      assert.deepEqual(JSON.parse(String(row?.payload_json)).parent_decision, {
        mode: "standalone",
        parent_id: null,
        decided_by: "user",
        decided_at: scope.decided_at,
      });
    } finally {
      state.close();
    }
  });
}

test("beforeToolCall blocks create_ticket until group linking and conflicts are confirmed", async () => {
  const workspace = mkdtempSync(join(tmpdir(), "sdd-phase2-sdd-"));
  const client = new Client({ name: "phase2-sdd-test", version: "1" });
  try {
    await client.connect(
      new StdioClientTransport({
        command: process.execPath,
        args: [
          "--no-warnings=ExperimentalWarning",
          fileURLToPath(new URL("../../sdd/mcp.mjs", import.meta.url)),
          "--workspace",
        ],
        cwd: workspace,
        env: { ...process.env, SDD_WORKSPACE: workspace, SDD_AGENT_WORKFLOW: "work" },
      }),
    );
    const run_id = randomUUID();
    const result = await client.callTool({
      name: "ticket_create",
      arguments: { run_id, type: "task", title: "Unscoped SDD task" },
    });
    assert.equal(result.isError, true, "sdd-group-gate-unblocked");
    assert.match(result.content[0].text, /group|parent|conflict/i);
    const parent = JSON.parse(
      execFileSync(
        process.execPath,
        [
          fileURLToPath(new URL("../../cli/sdd.mjs", import.meta.url)),
          "ticket",
          "create",
          "--type",
          "group",
          "--title",
          "Existing group",
          "--json",
        ],
        { cwd: workspace, env: { ...process.env, SDD_WORKSPACE: workspace }, encoding: "utf8" },
      ),
    );
    const bypass = await client.callTool({
      name: "ticket_create",
      arguments: {
        run_id,
        type: "task",
        title: "Unconfirmed parent",
        parent_id: parent.id,
      },
    });
    assert.equal(bypass.isError, true, "A supplied parent ID is not a decision");
    assert.match(bypass.content[0].text, /group-confirmation-required/);
  } finally {
    await client.close().catch(() => {});
    rmSync(workspace, { recursive: true, force: true });
  }
});

test("DAG preserves independent write scopes and rejects cycles and overlapping parallel writes", () => {
  const plan = [
    "- [ ] A Backend",
    "  - parallel_group: build",
    "  - write_scope: source/api",
    "  - acceptance_ids: AC-1",
    "- [ ] B UI",
    "  - parallel_group: build",
    "  - write_scope: source/ui",
    "  - acceptance_ids: AC-2",
    "- [ ] C Integrate",
    "  - depends_on: A, B",
  ].join("\n");
  const steps = parseParallelPlan(plan);
  assert.deepEqual(steps[0].write_scope, ["source/api"]);
  assert.equal(steps[1].parallel_group, "build");
  assert.deepEqual(steps[1].acceptance_ids, ["AC-2"]);
  assert.deepEqual(steps[2].depends_on, ["A", "B"]);
  assert.throws(() => parseParallelPlan(plan.replace("source/ui", "source/api/view")), /overlap/);
  assert.throws(() => parseParallelPlan(plan.replace("A Backend", "A Backend\n  - depends_on: C")), /cycle/);
  assert.throws(() => parseParallelPlan(plan.replace("A, B", "A, D")), /Unknown dependency/);
});

test("Phase 2 compacts a specification before its dependency-aware plan", () => {
  const plan = "- [ ] P1 Prepare context\n- [ ] P2 Implement runtime\n- [ ] P3 Verify candidate";
  const steps = parseParallelPlan(plan);
  assert.deepEqual(
    steps.map((step) => step.step_id),
    ["P1", "P2", "P3"],
  );
  const artifact = compactSpecArtifact({
    runId: "run-1",
    specification: "# Spec\nScope",
    plan,
    sourceRefs: ["revision:1"],
  });
  assert.equal(artifact.kind, "spec_artifact");
  assert.equal(artifact.plan_steps.length, 3);
});

const multiProjectLayout = { projects: ["services/jobs", "packages/protocol", "clients/cli", "clients/admin"] };
const multiProjectCase = {
  criterionId: "AC-1",
  testId: "job status",
  expectedRedAssertion: "job-status",
  command: [process.execPath, "--test"],
  testFiles: ["services/jobs/status.test.mjs"],
};

function multiProjectTicket(scope: string, dependency: string) {
  const step = (id: string, project: string, paths: string, contracts: string) =>
    `- [ ] ${id}. Implement ${project}
  - project: ${project}
  - rule_ids: CON-001
  - write_scope: ${paths}
  - acceptance_ids: AC-1
  ${contracts}
  - native_tdd: ${JSON.stringify({
    ...multiProjectCase,
    testId: project === "services/jobs" ? multiProjectCase.testId : "protocol status",
    testFiles: [project + "/status.test.mjs"],
  })}`;
  return {
    specification: `## Product Context
SCN-001 Read a job. CT-001 Job status response.
## Objective
Expose job status.
## Acceptance Criteria
- AC-1 (SCN-001, CT-001): Display the job status.
## Constraints
Retain compatible status values.
## Out of Scope
Job submission.`,
    execution_plan: [
      `## Planning revision
| Root | Branch | Commit | Changes |
| --- | --- | --- | --- |
| source/jobs | main | ${"a".repeat(40)} | Clean |

Dependencies: None.

## Scenario and contract coverage
| Scenario | Criterion | Contract | Step | Case |
| --- | --- | --- | --- | --- |
| SCN-001 | AC-1 | CT-001 | P1, P2 | TDD-01, TDD-02 |

## Steps`,
      step("P1", "packages/protocol", "packages/protocol", "- provides: CT-001"),
      "  - Cases: TDD-01 protocol status",
      step("P2", "services/jobs", scope, `- consumes: CT-001\n  - depends_on: ${dependency}`),
      "  - Cases: TDD-02 job status\n  - Verify: Run the job status test.",
      "## Native TDD input\n```sdd-tdd\n" + JSON.stringify(multiProjectCase) + "\n```",
    ].join("\n"),
  };
}

test("managed SDD rejects a step spanning registered subprojects", () => {
  const issues = (scope: string) => managedPlanIssues(multiProjectTicket(scope, "P1."), multiProjectLayout);
  assert.match(
    issues("services/jobs, clients/admin").join("\n"),
    /P2.*write_scope.*services\/jobs/,
    "multi-project-step-scope",
  );
  assert.deepEqual(issues("services/jobs"), []);
});

test("managed SDD validates producer and consumer prerequisites", () => {
  const issues = managedPlanIssues(multiProjectTicket("services/jobs", ""), multiProjectLayout);
  assert.match(issues.join("\n"), /P2.*CT-001.*P1/, "multi-project-contract-owner");
});

function sourceDiscoveryFixture(t: import("node:test").TestContext, checkout: string, projects: string[]) {
  const root = mkdtempSync(join(tmpdir(), "sdd-source-discovery-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const source = join(root, checkout);
  mkdirSync(source, { recursive: true });
  const git = (...args: string[]) =>
    execFileSync(
      "git",
      ["-c", "user.name=Test", "-c", "user.email=test@example.org", "-c", "commit.gpgSign=false", ...args],
      { cwd: source, encoding: "utf8" },
    ).trim();
  git("init", "-q");
  writeFileSync(join(source, "package.json"), JSON.stringify({ private: true, workspaces: projects }));
  for (const project of projects) {
    mkdirSync(join(source, project), { recursive: true });
    writeFileSync(join(source, project, "package.json"), JSON.stringify({ name: project.split("/").at(-1) }));
  }
  git("add", ".");
  git("commit", "-qm", "Tracked module boundaries");
  return {
    root,
    source,
    git,
    ticket: {
      events: [{ type: "ticket.planning_context_delivered", payload: { checkout, head: git("rev-parse", "HEAD") } }],
      execution_plan: "",
    },
  };
}

test("managed SDD discovers project boundaries from configured sources", async (t) => {
  const { managedSubprojectLayout } = await import("../../tickets/application/managed-ticket-plan.mjs");
  const projects = ["commands/terminal", "libraries/protocol", "plugins/alerting", "workers/jobs/nightly"];
  const f = sourceDiscoveryFixture(t, "source/product", projects);
  mkdirSync(join(f.source, "scratch"), { recursive: true });
  writeFileSync(join(f.source, "scratch/package.json"), '{"name":"untracked"}');
  const layout = managedSubprojectLayout(f.ticket, { sources: ["source/product"] }, f.root);
  assert.deepEqual(layout?.projects, projects, "project-discovery-from-sources");
});

test("discovery keeps independent Git roots distinct", async (t) => {
  const { managedSubprojectLayout } = await import("../../tickets/application/managed-ticket-plan.mjs");
  const projects = ["adapters/rest", "packages/schema"];
  const f = sourceDiscoveryFixture(t, "source/product", projects);
  f.git("init", "-q", "vendor-independent");
  writeFileSync(join(f.source, "vendor-independent/package.json"), '{"name":"vendor"}');
  const layout = managedSubprojectLayout(f.ticket, { sources: ["source"] }, f.root);
  assert.deepEqual(layout?.projects, projects, "discovery-independent-git-root");
  assert.equal(managedSubprojectLayout(f.ticket, { sources: ["other"] }, f.root), undefined);
});
