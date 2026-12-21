import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

function installSourceFixtures(workspace: string) {
  for (const type of ["tracker", "queue"]) {
    const directory = join(workspace, ".agents", "skills", `${type}-source`);
    mkdirSync(directory, { recursive: true });
    writeFileSync(
      join(directory, "SKILL.md"),
      `---\nname: ${type}-source\ndescription: Read a test requirement fixture.\nmetadata:\n  capabilities: requirement-source\n  source-types: ${type}\n---\n\n# Test Source\n`,
    );
  }
}

test("the same planning workflow reads both provider declarations while a refreshed specification requires reapproval", (t) => {
  const workspace = mkdtempSync(join(tmpdir(), "sdd-source-planning-"));
  t.after(() => rmSync(workspace, { recursive: true, force: true }));
  const cli = fileURLToPath(new URL("../../cli/sdd.mjs", import.meta.url));
  cpSync(new URL("../../../.agents", import.meta.url), join(workspace, ".agents"), { recursive: true });
  installSourceFixtures(workspace);
  const run = (...args: string[]) =>
    JSON.parse(
      execFileSync(process.execPath, [cli, ...args, "--json"], {
        cwd: workspace,
        encoding: "utf8",
        env: { ...process.env, SDD_WORKSPACE: workspace, SDD_DB: join(workspace, "workspace.sqlite") },
      }),
    );
  const workflow = run("workflow", "task-planning");
  assert.deepEqual(workflow.nodes.find(({ key }: { key: string }) => key === "intake").capabilities, [
    "requirement-source",
  ]);
  const fixtures = [
    {
      type: "tracker",
      id: "tracker/task-42",
      url: "https://tracker.invalid/tasks/42",
    },
    { type: "queue", id: "queue/work-item-42", url: "https://queue.invalid/items/42" },
  ];
  for (const source of fixtures) {
    const provider = run("skills", "--capability", "requirement-source", "--source-type", source.type);
    assert.equal(provider.selected.name, `${source.type}-source`);
    const ticket = run(
      "ticket",
      "create",
      "--title",
      `Plan from ${source.type}`,
      "--type",
      "task",
      "--source-type",
      source.type,
      "--source-id",
      source.id,
      "--source-url",
      source.url,
      "--source-snapshot",
      "Requirement v1: Show the last successful export.",
      "--source-evidence",
      JSON.stringify([{ type: "link", url: source.url, label: "Requirement v1" }]),
      "--specification",
      `Show the last export. Evidence: ${source.url}; project rule export-visibility@1; memory observation export-v1; src/export.ts:10.`,
      "--execution-plan",
      "- [ ] Display the export timestamp",
    );
    assert.equal(ticket.source_id, source.id);
    assert.match(ticket.specification, /project rule.+memory observation.+src\/export\.ts/);
    const approved = run("ticket", "approve", String(ticket.id));
    assert.ok(approved.user_reviewed);
    const revised = run(
      "ticket",
      "update",
      String(ticket.id),
      "--source-snapshot",
      "Requirement v2: Show failed exports too.",
      "--specification",
      `Show successful and failed exports. Evidence: ${source.url}`,
      "--revision-reason",
      "Requirement v2: Show failed exports too.",
    );
    assert.equal(revised.source_id, source.id);
    assert.match(revised.source_snapshot, /v2/);
    assert.ok(!revised.user_reviewed);
  }
  assert.equal(run("workflow", "task-planning").version, workflow.version);
});

test(
  "workspace API resolves a provider and preserves capabilities when copying and saving a workflow",
  { timeout: 30_000 },
  async (t) => {
    const workspace = mkdtempSync(join(tmpdir(), "sdd-capability-api-"));
    cpSync(new URL("../../../.agents", import.meta.url), join(workspace, ".agents"), { recursive: true });
    installSourceFixtures(workspace);
    const cli = fileURLToPath(new URL("../../cli/sdd.mjs", import.meta.url));
    const server = spawn(process.execPath, [cli, "serve", "--host", "127.0.0.1", "--port", "0"], {
      cwd: workspace,
      env: {
        ...process.env,
        SDD_WORKSPACE: workspace,
        SDD_DB: join(workspace, "workspace.sqlite"),
        SDD_MASTER_KEY_FILE: join(workspace, "master.key"),
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    const closed = once(server, "close");
    t.after(async () => {
      server.kill();
      await closed;
      rmSync(workspace, { recursive: true, force: true });
    });
    const base = await new Promise<string>((resolve, reject) => {
      let output = "";
      server.stderr.on("data", (chunk) => {
        output += chunk;
      });
      server.stdout.on("data", (chunk) => {
        output += chunk;
        const match = output.match(/SDD Space running at (http:\/\/127\.0\.0\.1:\d+)/);
        if (match) resolve(match[1]);
      });
      server.once("error", reject);
      server.once("close", () => reject(new Error(output)));
      t.signal.addEventListener("abort", () => reject(t.signal.reason), { once: true });
    });
    const get = async (path: string, input?: unknown) => {
      const response = await fetch(
        new URL(path, base),
        input === undefined
          ? undefined
          : {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify(input),
            },
      );
      assert.ok(response.ok, `${response.status}: ${path}`);
      return response.json();
    };
    const provider = await get("/api/skills?capability=requirement-source&source_type=tracker");
    assert.equal(provider.selected.name, "tracker-source");
    const copied = await get("/api/workflows", { name: "planning-copy", copy_from: "task-planning" });
    assert.deepEqual(copied.nodes.find(({ key }: { key: string }) => key === "intake").capabilities, [
      "requirement-source",
    ]);
    const intake = copied.nodes.find(({ key }: { key: string }) => key === "intake");
    intake.capabilities.push("project-knowledge");
    const saved = await get("/api/workflows/planning-copy", copied);
    const reloaded = await get("/api/workflows/planning-copy");
    assert.equal(saved.version, reloaded.version);
    assert.deepEqual(reloaded.nodes.find(({ key }: { key: string }) => key === "intake").capabilities, [
      "requirement-source",
      "project-knowledge",
    ]);
  },
);
