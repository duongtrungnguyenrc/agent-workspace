import { confirmReplanScope } from "../sdd/runtime/phases/phase2-sdd.mjs";
import { reopenSdd } from "../sdd/runtime/phases/reopen-sdd.mjs";
import { decideDeliveryGate } from "../sdd/runtime/phases/phase4-deliver.mjs";
import { consumeOperation } from "../sdd/runtime/automatic-assignment.mjs";
import { dispatchManagedEvent } from "./hook-runtime.mjs";
import { readFileSync } from "node:fs";
import { parseArgs, usage } from "./args.mjs";
import { QUIET_BY_DEFAULT, TICKET_MUTATIONS, runCommand } from "./commands.mjs";
import { openDb, serve, warnWorkspaceDrift } from "./domain.mjs";
import { SddError, fail } from "./errors.mjs";
import { print } from "./output.mjs";
import { setupHarness, configureWorkspaceHook, configureWorkspaceSubagent } from "./agent-setup.mjs";
import { workspaceSubagentHarnesses } from "./agent-subagent-config.mjs";
import { nativeHarnesses, runAgentNativeHook } from "./agent-native-hook.mjs";
import {
  agentAssignmentEnvironment,
  confirmAgentIntake,
  confirmStandaloneIntake,
  resumeAgentIntake,
} from "../sdd/runtime/agent-runtime.mjs";
import { workspaceRoot } from "../workspace/paths.mjs";
import { validateWorkflowJson } from "../sdd/application/validate-workflow.ts";
import { workflowValidationInterfaces } from "../sdd/interfaces/workflow-validation.ts";

function main(argv) {
  const args = parseArgs(argv);
  if (args.help || args._.length === 0) usage(args.help ? 0 : 2);
  const [command, id] = args._;
  if (command === "workflow-reopen-sdd") {
    if (process.env.SDD_AGENT_WORKFLOW === "read-only") fail("This SDD session is read-only");
    if (process.env.SDD_WORKFLOW_RUN_ID && process.env.SDD_WORKFLOW_RUN_ID !== args.run_id)
      fail("Workflow run does not match this session");
    const ticket = agentAssignmentEnvironment(process.env)?.id;
    const db = openDb();
    if (
      ticket &&
      Number(db.prepare("SELECT ticket_id FROM workflow_runs WHERE id = ?").get(args.run_id)?.ticket_id) !==
        Number(ticket)
    )
      fail("Workflow run does not match this assignment");
    print(
      reopenSdd(db, {
        run_id: args.run_id,
        expected_revision: Number(args.expected_revision),
        command_id: args.command_id,
        reason: args.reason,
      }),
      true,
    );
    return;
  }
  if (command === "workflow-scope-confirm") {
    if (process.env.SDD_AGENT_WORKFLOW || process.env.SDD_AGENT_TICKET_ID || process.env.SDD_ASSIGNMENT_TOKEN)
      fail("Only the local user can confirm this decision");
    print(
      confirmReplanScope(openDb(), {
        run_id: args.run_id,
        expected_revision: Number(args.expected_revision),
        scope: args.scope,
      }),
      true,
    );
    return;
  }
  if (command === "workflow-gate") {
    if (process.env.SDD_AGENT_WORKFLOW || process.env.SDD_AGENT_TICKET_ID || process.env.SDD_ASSIGNMENT_TOKEN)
      fail("Only the local user can confirm this decision");
    print(
      decideDeliveryGate(openDb(), {
        run_id: args.run_id,
        gate_id: Number(args.gate_id),
        target_ref: args.target_ref,
        decision: args.decision,
      }),
      true,
    );
    return;
  }
  if (command === "agent-intake") {
    const [, action, handle, ticket] = args._;
    if (!handle) usage(2);
    if (action === "resume" && args._.length === 3) {
      print(resumeAgentIntake(openDb(), handle), true);
      return;
    }
    if (action === "confirm" && args._.length === 4) {
      if (process.env.SDD_AGENT_WORKFLOW || process.env.SDD_AGENT_TICKET_ID || process.env.SDD_ASSIGNMENT_TOKEN) {
        fail("Managed intake confirmation must be run by the local user outside the agent session");
      }
      if (ticket === "standalone" || ticket === "create-group") {
        print(confirmStandaloneIntake(openDb(), handle, ticket), true);
        return;
      }
      if (!/^[1-9]\d*$/.test(ticket) || !Number.isSafeInteger(Number(ticket))) fail("Invalid scope ticket ID");
      print(confirmAgentIntake(openDb(), handle, Number(ticket)), true);
      return;
    }
    usage(2);
  }
  if (command === "setup") {
    if (args._.length !== 1 || Object.keys(args).some((key) => !["_", "harness", "json"].includes(key))) usage(2);
    print(setupHarness(workspaceRoot, args.harness), true);
    return;
  }
  if (command === "agent-subagents") {
    if (
      args._.length !== 2 ||
      !["install", "uninstall"].includes(id) ||
      !workspaceSubagentHarnesses.includes(args.harness)
    )
      usage(2);
    print(configureWorkspaceSubagent(workspaceRoot, args.harness, id === "install"), true);
    return;
  }
  if (command === "agent-hooks") {
    if (args._.length !== 2) usage(2);
    if (id === "dispatch") {
      if (!nativeHarnesses.includes(args.harness)) fail("Unknown coding agent harness");
      const binding = agentAssignmentEnvironment(process.env);
      const workflow = process.env.SDD_AGENT_WORKFLOW;
      if (workflow === "read-only" || (!binding && workflow !== "work")) {
        if (args.harness === "antigravity") print({}, true);
        return;
      }
      const result = runAgentNativeHook(
        { open: openDb, dispatch: (request) => dispatchManagedEvent(openDb, request) },
        binding?.id,
        args,
      );
      if (result) print(result, true);
      return;
    }
    if (!["install", "uninstall"].includes(id) || !["codex", "antigravity"].includes(args.harness)) usage(2);
    print(configureWorkspaceHook(workspaceRoot, args.harness, id === "install"), true);
    return;
  }
  if (command === "serve") return serve(args);
  if (command === "sdd-workflow-schema") {
    print(workflowValidationInterfaces(), true);
    return;
  }
  if (command === "sdd-validate-workflow") {
    if (!id || args._.length !== 2) usage(2);
    const result = validateWorkflowJson(readFileSync(id, "utf8"));
    print(result, true);
    if (!result.valid) process.exitCode = 2;
    return;
  }

  if (
    [
      "start",
      "move",
      "progress-log",
      "verify",
      "local-review",
      "approve",
      "review",
      "add-commit",
      "pr",
      "pipeline",
      "close",
      "update",
      "conflict-resolve",
      "conflict-assess",
    ].includes(command)
  ) {
    const binding = agentAssignmentEnvironment(process.env);
    if (
      (binding || process.env.SDD_AGENT_WORKFLOW === "work") &&
      (["approve", "conflict-resolve"].includes(command) || (command === "local-review" && args.status !== "requested"))
    )
      fail("Only the local user can confirm this decision");
    if (binding) {
      if (String(binding.id) !== id || (args.assignment_token !== undefined && args.assignment_token !== binding.token))
        fail("Command must match the assignment");
      if (["start", "move", "progress-log", "verify", "local-review"].includes(command))
        args.assignment_token = binding.token;
    }
  }
  const db = openDb();
  const operation =
    command === "start" || (command === "move" && args.status === "in_progress")
      ? "start-implementation"
      : command === "progress-log" && args.step_status
        ? "update-step"
        : command === "verify"
          ? "verify"
          : command === "local-review" && args.status === "requested"
            ? "request-review"
            : undefined;
  if (operation && !args.assignment_token) args.assignment_token = consumeOperation(db, id, operation);
  const result = runCommand(db, command, id, args);
  if (result === undefined) usage(2);
  if (command === "verify" && !result.passed) process.exitCode = 1;
  print(
    result,
    args.json ||
      command === "agent-native-hook" ||
      command === "verify" ||
      command === "link-revision" ||
      command === "graph",
    args.quiet ?? (QUIET_BY_DEFAULT.has(command) ? !args.json : false),
  );
  if (TICKET_MUTATIONS.has(command) && id) warnWorkspaceDrift(db, id);
}

export async function runWorkspaceCli(argv) {
  try {
    await main(argv);
  } catch (error) {
    if (error instanceof SddError) {
      console.error(error.message);
      process.exit(error.code);
    }
    if (error && error.code === "ERR_SQLITE_ERROR" && /locked|busy/i.test(String(error.message))) {
      console.error(
        `database is busy (${error.message}); another process held the lock for more than 5s. Retry the command.`,
      );
      process.exit(3);
    }
    throw error;
  }
}
