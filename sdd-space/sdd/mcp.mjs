#!/usr/bin/env node
import { parseArgs } from "node:util";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { openDb } from "../cli/domain.mjs";
import { createWorkspaceMcp } from "./interfaces/mcp-workspace.mjs";
import { agentAssignmentEnvironment } from "./runtime/agent-runtime.mjs";

async function main() {
  const { values } = parseArgs({
    options: { workspace: { type: "boolean" }, help: { type: "boolean" } },
  });
  if (values.help) {
    console.log("SDD MCP --workspace   Local ticket tools over stdio using SDD_WORKSPACE and SDD_DB");
    return;
  }
  if (!values.workspace) throw new Error("Pass --workspace to connect to the ticket workspace.");
  const binding = agentAssignmentEnvironment(process.env);
  const db = openDb();
  try {
    const server = createWorkspaceMcp(db, binding);
    server.server.onclose = () => db.close();
    await server.connect(new StdioServerTransport());
  } catch (error) {
    db.close();
    throw error;
  }
}

try {
  await main();
} catch (error) {
  console.error(error.message);
  process.exitCode = 2;
}
