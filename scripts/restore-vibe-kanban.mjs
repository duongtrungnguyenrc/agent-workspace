import { resolve } from "node:path";
import { restoreWorkspace } from "./vibe-kanban-backup.mjs";

const [bundle, output, extra] = process.argv.slice(2);
if (!bundle || !output || extra) {
  console.error(
    "Usage: pnpm vk:restore <backup-bundle> <new-workspace-data-directory>",
  );
  process.exit(2);
}

const destination = resolve(output);
await restoreWorkspace(resolve(bundle), destination);
console.log(destination);
