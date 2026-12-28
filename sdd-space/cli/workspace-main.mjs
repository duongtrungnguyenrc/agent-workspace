import { runTddCommand } from "./tdd-command.mjs";
import { runWorkspaceCli } from "./workspace-command.mjs";

const args = process.argv.slice(2);
const [command, ...rest] = args;

if (!command || command === "--help" || command === "-h") {
  console.log(
    "SDD Space CLI\n\n  sdd ticket <command>    Ticket lifecycle and review\n  sdd serve               Start the workspace server\n  sdd workflow            Agent workflows\n  sdd skills              Installed skills\n\nRun sdd ticket --help for ticket and workspace commands.\n",
  );
  await runWorkspaceCli(["--help"]);
} else if (command === "tdd-check") {
  try {
    await runTddCommand(rest);
  } catch (error) {
    console.error(error.message);
    process.exitCode = 2;
  }
} else if (command === "ticket") {
  await runWorkspaceCli(rest);
} else {
  await runWorkspaceCli(args);
}
