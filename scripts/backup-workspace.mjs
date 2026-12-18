import { workspaceDatabasePath } from "../sdd-space/workspace/storage.ts";
import { workspaceRoot } from "../sdd-space/workspace/paths.mjs";
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { backupDatabase, backupWorkspace } from "./workspace-backup.mjs";

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { bundle: { type: "boolean" } },
});
const [output, extra] = positionals;
if (!output || extra) {
  console.error("Usage: pnpm sdd:backup [--bundle] <new-backup-path>");
  process.exit(2);
}

const source = workspaceDatabasePath(workspaceRoot);
const destination = resolve(output);
await (values.bundle ? backupWorkspace : backupDatabase)(source, destination);
console.log(destination);
