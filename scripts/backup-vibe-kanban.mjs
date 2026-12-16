import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { backupDatabase, backupWorkspace } from "./vibe-kanban-backup.mjs";

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { bundle: { type: "boolean" } },
});
const [output, extra] = positionals;
if (!output || extra) {
  console.error("Usage: pnpm vk:backup [--bundle] <new-backup-path>");
  process.exit(2);
}

const source = resolve(
  process.env.VIBE_KANBAN_DB || ".vibe-kanban/vibe-kanban.sqlite",
);
const destination = resolve(output);
await (values.bundle ? backupWorkspace : backupDatabase)(source, destination);
console.log(destination);
