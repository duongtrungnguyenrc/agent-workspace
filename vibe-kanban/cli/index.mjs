#!/usr/bin/env node
import { parseArgs, usage } from "./args.mjs";
import { QUIET_BY_DEFAULT, TICKET_MUTATIONS, runCommand } from "./commands.mjs";
import { openDb, serve, warnWorkspaceDrift } from "./domain.mjs";
import { VibeKanbanError } from "./errors.mjs";
import { print } from "./output.mjs";

// Pairing reaches across the network to another workspace, so a command's result may not be ready yet.
async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help || args._.length === 0) usage(args.help ? 0 : 2);
  const [command, id] = args._;
  if (command === "serve") return serve(args);

  const db = openDb();
  const result = await runCommand(db, command, id, args);
  if (result === undefined) usage(2);
  print(
    result,
    args.json,
    args.quiet ?? (QUIET_BY_DEFAULT.has(command) ? !args.json : false),
  );
  if (TICKET_MUTATIONS.has(command) && id) warnWorkspaceDrift(db, id);
}

function report(error) {
  if (error instanceof VibeKanbanError) {
    console.error(error.message);
    process.exit(error.code);
  }
  if (
    error &&
    error.code === "ERR_SQLITE_ERROR" &&
    /locked|busy/i.test(String(error.message))
  ) {
    console.error(
      `database is busy (${error.message}); another process held the lock for more than 5s. Retry the command.`,
    );
    process.exit(3);
  }
  throw error;
}

main().catch(report);
