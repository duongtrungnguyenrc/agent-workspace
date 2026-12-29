import { runTddCommand } from "./tdd-command.mjs";
import { runWorkspaceCli } from "./workspace-command.mjs";
import { workspaceRoot } from "../workspace/paths.mjs";
import { loadWorkspaceConfig } from "../workspace/engine-config.ts";

const args = process.argv.slice(2);
const [command, ...rest] = args;

if (!command || command === "--help" || command === "-h") {
  console.log(
    "SDD Space CLI\n\n  sdd ticket <command>    Ticket lifecycle and review\n  sdd serve               Start the workspace server\n  sdd workflow            Agent workflows\n  sdd skills              Installed skills\n  sdd config --json       Read workspace engine configuration\n\nRun sdd ticket --help for ticket and workspace commands.\n",
  );
  await runWorkspaceCli(["--help"]);
} else if (command === "tdd-check") {
  try {
    await runTddCommand(rest);
  } catch (error) {
    console.error(error.message);
    process.exitCode = 2;
  }
} else if (command === "config") {
  try {
    console.log(JSON.stringify(loadWorkspaceConfig(workspaceRoot), null, 2));
  } catch (error) {
    console.error(JSON.stringify(error.workspaceConfig || { message: error.message }));
    process.exitCode = 2;
  }
} else if (command === "ticket") {
  await runWorkspaceCli(rest);
} else {
  await runWorkspaceCli(args);
}
