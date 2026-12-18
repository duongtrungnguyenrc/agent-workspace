import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, renameSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

const cli = fileURLToPath(new URL("../../cli/sdd.mjs", import.meta.url));
const backup = fileURLToPath(new URL("../../../scripts/backup-workspace.mjs", import.meta.url));
const restore = fileURLToPath(new URL("../../../scripts/restore-workspace.mjs", import.meta.url));

test("the renamed workspace still opens existing databases and restores previous bundles", (t) => {
  const root = mkdtempSync(join(tmpdir(), "sdd-storage-transition-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const currentStorage = join(root, ".sdd-space");
  const previousName = "vibe-kanban";
  const previousStorage = join(root, "." + previousName);
  const env = { ...process.env, SDD_WORKSPACE: root, SDD_DB: "", VIBE_KANBAN_DB: "" };
  const run = (entry: string, ...args: string[]) =>
    execFileSync(process.execPath, ["--disable-warning=ExperimentalWarning", entry, ...args], {
      cwd: root,
      env,
      encoding: "utf8",
    });
  const list = () => JSON.parse(run(cli, "ticket", "list", "--json"));

  const ticket = JSON.parse(run(cli, "ticket", "create", "--title", "Retained ticket", "--json"));
  assert.ok(existsSync(join(currentStorage, "workspace.sqlite")));
  renameSync(join(currentStorage, "workspace.sqlite"), join(currentStorage, previousName + ".sqlite"));
  renameSync(currentStorage, previousStorage);
  assert.equal(list()[0].id, ticket.id);
  assert.equal(existsSync(currentStorage), false);

  const bundle = join(root, "backup");
  execFileSync(process.execPath, ["--disable-warning=ExperimentalWarning", backup, "--bundle", bundle], {
    cwd: tmpdir(),
    env,
    encoding: "utf8",
  });
  renameSync(join(bundle, "workspace.sqlite"), join(bundle, previousName + ".sqlite"));
  run(restore, bundle, currentStorage);
  assert.ok(existsSync(join(currentStorage, "workspace.sqlite")));
  assert.equal(list()[0].title, "Retained ticket");

  const empty = join(root, "explicit.sqlite");
  env.SDD_DB = empty;
  assert.deepEqual(list(), []);
  assert.ok(existsSync(empty));
  assert.ok(existsSync(join(previousStorage, previousName + ".sqlite")));
});
