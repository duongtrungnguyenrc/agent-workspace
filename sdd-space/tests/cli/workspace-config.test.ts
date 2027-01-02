import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { once } from "node:events";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const cli = fileURLToPath(new URL("../../cli/sdd.mjs", import.meta.url));

function runTicket(workspace: string, ...args: string[]) {
  return JSON.parse(
    execFileSync(process.execPath, ["--no-warnings=ExperimentalWarning", cli, "ticket", ...args, "--json"], {
      cwd: workspace,
      env: { ...process.env, SDD_WORKSPACE: workspace },
      encoding: "utf8",
    }),
  );
}

function runConfig(workspace: string) {
  return JSON.parse(
    execFileSync(process.execPath, ["--no-warnings=ExperimentalWarning", cli, "config", "--json"], {
      cwd: workspace,
      env: { ...process.env, SDD_WORKSPACE: workspace },
      encoding: "utf8",
    }),
  );
}

test("workspace startup creates configuration and preserves existing tickets", () => {
  const workspace = mkdtempSync(join(tmpdir(), "sdd-workspace-config-"));
  try {
    mkdirSync(join(workspace, ".vibe-kanban"));
    const created = runTicket(workspace, "create", "--type", "group", "--title", "Existing workspace ticket");

    const tickets = runTicket(workspace, "list");
    assert.equal(tickets.length, 1);
    assert.equal(tickets[0].id, created.id);
    assert.equal(tickets[0].title, "Existing workspace ticket");
    assert.equal(existsSync(join(workspace, "sdd.workspace.json")), true, "config-bootstrap-missing");
    assert.equal(existsSync(join(workspace, ".sdd-space")), false);
  } finally {
    rmSync(workspace, { recursive: true, force: true });
  }
});

test("custom configuration is byte-stable and exposed through read-only inspection", async () => {
  const workspace = mkdtempSync(join(tmpdir(), "sdd-workspace-custom-"));
  const configPath = join(workspace, "sdd.workspace.json");
  const configText = `${JSON.stringify(
    {
      version: 1,
      sources: [],
      approvals: { sdd_review: false, local_review: true, pr_review: false },
    },
    null,
    2,
  )}\n`;
  writeFileSync(configPath, configText);
  const env = { ...process.env, SDD_WORKSPACE: workspace };
  const client = new Client({ name: "workspace-config-test", version: "1" });
  try {
    const cliConfig = runConfig(workspace);
    assert.deepEqual(cliConfig.config.sources, []);
    assert.equal(cliConfig.config.approvals.sdd_review, false);
    assert.equal(readFileSync(configPath, "utf8"), configText);

    await client.connect(
      new StdioClientTransport({
        command: process.execPath,
        args: [
          "--no-warnings=ExperimentalWarning",
          fileURLToPath(new URL("../../sdd/mcp.mjs", import.meta.url)),
          "--workspace",
        ],
        cwd: workspace,
        env,
      }),
    );
    const tools = await client.listTools();
    const configTool = tools.tools.find((tool) => tool.name === "workspace_config_get");
    assert.equal(configTool?.annotations?.readOnlyHint, true);
    assert.equal(
      tools.tools.some((tool) => /workspace_config_(set|update|write)/.test(tool.name)),
      false,
    );
    const result = await client.callTool({ name: "workspace_config_get", arguments: {} });
    assert.equal(result.isError, undefined);
    const mcpConfig = JSON.parse(result.content[0].text);
    assert.equal(mcpConfig.config_revision, cliConfig.config_revision);
    assert.deepEqual(mcpConfig.config, cliConfig.config);
    assert.equal(readFileSync(configPath, "utf8"), configText);
  } finally {
    await client.close().catch(() => {});
    rmSync(workspace, { recursive: true, force: true });
  }
});

test("workspace storage path is read from configuration without an SDD_DB launch override", () => {
  const workspace = mkdtempSync(join(tmpdir(), "sdd-workspace-storage-config-"));
  const configuredDatabase = join(workspace, "runtime", "tickets.sqlite");
  const configPath = join(workspace, "sdd.workspace.json");
  try {
    mkdirSync(join(workspace, "runtime"), { recursive: true });
    writeFileSync(
      configPath,
      `${JSON.stringify(
        {
          version: 1,
          sources: [],
          approvals: { sdd_review: true, local_review: true, pr_review: true },
          storage: { database: "runtime/tickets.sqlite" },
        },
        null,
        2,
      )}\n`,
    );
    const env = { ...process.env, SDD_WORKSPACE: workspace };
    const created = JSON.parse(
      execFileSync(
        process.execPath,
        ["--no-warnings=ExperimentalWarning", cli, "ticket", "create", "--title", "Configured storage", "--json"],
        {
          cwd: workspace,
          env,
          encoding: "utf8",
        },
      ),
    );
    assert.ok(created.id);
    assert.equal(existsSync(configuredDatabase), true);
    assert.equal(existsSync(join(workspace, ".sdd-space", "workspace.sqlite")), false);
  } finally {
    rmSync(workspace, { recursive: true, force: true });
  }
});

test("concurrent first starts publish one complete configuration", async () => {
  const workspace = mkdtempSync(join(tmpdir(), "sdd-workspace-concurrent-"));
  try {
    mkdirSync(join(workspace, "source", "frontend"), { recursive: true });
    mkdirSync(join(workspace, "source", "backend"), { recursive: true });
    const env = { ...process.env, SDD_WORKSPACE: workspace };
    const starts = [0, 1].map(() => {
      const child = spawn(process.execPath, ["--no-warnings=ExperimentalWarning", cli, "config", "--json"], {
        cwd: workspace,
        env,
        stdio: ["ignore", "pipe", "pipe"],
      });
      let output = "";
      child.stdout.on("data", (chunk) => {
        output += chunk;
      });
      return { child, output: () => output };
    });
    const outputs = await Promise.all(
      starts.map(async ({ child, output }) => {
        const [code] = await once(child, "exit");
        assert.equal(code, 0);
        return JSON.parse(output());
      }),
    );
    assert.deepEqual(outputs[0], outputs[1]);
    assert.deepEqual(outputs[0].config.sources, ["source/backend", "source/frontend"]);
    assert.equal(readFileSync(join(workspace, "sdd.workspace.json"), "utf8").endsWith("\n"), true);
  } finally {
    rmSync(workspace, { recursive: true, force: true });
  }
});

test("invalid workspace configuration remains available with a structured diagnostic", () => {
  const workspace = mkdtempSync(join(tmpdir(), "sdd-workspace-invalid-"));
  const configPath = join(workspace, "sdd.workspace.json");
  const invalid = '{"version":1,"sources":["../outside"],"approvals":{}}';
  try {
    writeFileSync(configPath, invalid);
    const result = spawnSync(process.execPath, ["--no-warnings=ExperimentalWarning", cli, "config", "--json"], {
      cwd: workspace,
      env: { ...process.env, SDD_WORKSPACE: workspace },
      encoding: "utf8",
    });
    assert.notEqual(result.status, 0);
    assert.deepEqual(JSON.parse(result.stderr), {
      file: "sdd.workspace.json",
      field: "approvals.sdd_review",
      code: "invalid-schema",
      message: "Invalid input: expected boolean, received undefined",
    });
    assert.equal(readFileSync(configPath, "utf8"), invalid);
  } finally {
    rmSync(workspace, { recursive: true, force: true });
  }
});

test("source paths that escape the workspace are rejected before mutation", () => {
  const workspace = mkdtempSync(join(tmpdir(), "sdd-workspace-scope-"));
  const configPath = join(workspace, "sdd.workspace.json");
  try {
    for (const source of ["/tmp/outside", "../outside"]) {
      const invalid = `${JSON.stringify({
        version: 1,
        sources: [source],
        approvals: { sdd_review: true, local_review: true, pr_review: true },
      })}\n`;
      writeFileSync(configPath, invalid);
      const result = spawnSync(process.execPath, ["--no-warnings=ExperimentalWarning", cli, "config", "--json"], {
        cwd: workspace,
        env: { ...process.env, SDD_WORKSPACE: workspace },
        encoding: "utf8",
      });
      assert.notEqual(result.status, 0);
      const diagnostic = JSON.parse(result.stderr);
      assert.equal(diagnostic.file, "sdd.workspace.json");
      assert.equal(diagnostic.field, "sources");
      assert.equal(diagnostic.code, source.startsWith("/") ? "absolute-path" : "path-traversal");
      assert.equal(readFileSync(configPath, "utf8"), invalid);
    }
  } finally {
    rmSync(workspace, { recursive: true, force: true });
  }
});
