import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createWorkspaceMcp } from "../../sdd/interfaces/mcp-workspace.mjs";

test("workspace MCP returns the configured base branch and source paths", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "sdd-workspace-config-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  writeFileSync(
    join(root, "sdd-workspace.json"),
    JSON.stringify({
      baseBranch: "release",
      sources: ["apps/api", "apps/web"],
      owners: ["platform"],
    }),
  );

  const server = createWorkspaceMcp(null, root);
  const client = new Client({ name: "workspace-config-test", version: "1.0.0" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  await client.connect(clientTransport);
  t.after(async () => {
    await client.close();
    await server.close();
  });

  const tools = await client.listTools();
  assert.ok(tools.tools.some(({ name }) => name === "workspace_config_get"));
  const result = await client.callTool({ name: "workspace_config_get", arguments: {} });
  assert.deepEqual(JSON.parse(result.content[0].text), {
    root,
    configFile: "sdd-workspace.json",
    config: {
      baseBranch: "release",
      sources: ["apps/api", "apps/web"],
      owners: ["platform"],
    },
  });
});

test("workspace MCP reports invalid configuration instead of returning partial settings", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "sdd-workspace-config-invalid-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));

  const server = createWorkspaceMcp(null, root);
  const client = new Client({ name: "workspace-config-invalid-test", version: "1.0.0" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  await client.connect(clientTransport);
  t.after(async () => {
    await client.close();
    await server.close();
  });

  const missing = await client.callTool({ name: "workspace_config_get", arguments: {} });
  assert.equal(missing.isError, true);
  assert.match(missing.content[0].text, /Workspace configuration not found/);

  writeFileSync(join(root, "sdd-workspace.json"), JSON.stringify({ baseBranch: "", sources: [] }));
  const invalid = await client.callTool({ name: "workspace_config_get", arguments: {} });
  assert.equal(invalid.isError, true);
  assert.match(invalid.content[0].text, /Invalid workspace configuration/);

  writeFileSync(join(root, "sdd-workspace.json"), JSON.stringify({ baseBranch: "main", sources: ["../outside"] }));
  const outsideSource = await client.callTool({ name: "workspace_config_get", arguments: {} });
  assert.equal(outsideSource.isError, true);
  assert.match(outsideSource.content[0].text, /sources must be workspace-relative/);
});
