#!/usr/bin/env node
import { runTddCommand } from "./tdd-command.mjs";
import { runWorkspaceCli } from "./workspace-command.mjs";

const workspaceCommands = new Set([
  "serve",
  "skills",
  "marketplace",
  "workflows",
  "workflow",
  "sdd-workflow-schema",
  "sdd-validate-workflow",
]);
const ticketCommands = new Set([
  "list",
  "smart-search",
  "detect-kind",
  "get",
  "brief",
  "branch-history",
  "link-revision",
  "create",
  "update",
  "delete",
  "activity",
  "comment",
  "request-changes",
  "questions",
  "start",
  "progress",
  "progress-log",
  "hold",
  "local-review",
  "close",
  "move",
  "add-commit",
  "pr",
  "pipeline",
  "action-log",
  "events",
  "reload",
  "seed",
]);
const sharedCommands = new Set(["approve", "review", "cancel"]);
const args = process.argv.slice(2);
const [command, ...rest] = args;

if (!command || command === "--help" || command === "-h") {
  console.log(
    "SDD Space CLI\n\n  sdd ticket <command>    Ticket lifecycle and review\n  sdd serve               Start the workspace server\n  sdd workflow            Agent workflows\n  sdd skills              Installed skills\n\nRun sdd ticket --help for ticket and workspace commands.\n",
  );
  runWorkspaceCli(["--help"]);
} else if (command === "tdd-check") {
  try {
    await runTddCommand(rest);
  } catch (error) {
    console.error(error.message);
    process.exitCode = 2;
  }
} else if (command === "ticket") {
  runWorkspaceCli(rest);
} else if (
  workspaceCommands.has(command) ||
  ticketCommands.has(command) ||
  (sharedCommands.has(command) && /^\d+$/.test(rest[0] ?? ""))
) {
  runWorkspaceCli(args);
} else {
  runWorkspaceCli(args);
}
