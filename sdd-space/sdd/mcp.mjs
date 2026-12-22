#!/usr/bin/env node
import { dirname, join } from "node:path";
import { createArtifacts } from "./persistence/artifacts.ts";
import { createArtifactBlobs } from "./filesystem/artifact-blobs.ts";
import { parseArgs } from "node:util";
import { z } from "zod";
import { serveWorkflowMcpHttp } from "./interfaces/mcp-http.ts";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { recordAudit } from "../server/security/audit.ts";
import { openDb } from "../cli/domain.mjs";
import { id } from "./contracts/v0.ts";
import { bindWorkflowMcp } from "./interfaces/mcp-workflow.ts";
import { createKnowledgeGraph } from "./persistence/knowledge-graph.ts";
import { createKnowledgeRetrieval } from "./persistence/knowledge-retrieval.ts";
import { createMachineCredentials } from "./persistence/machine-credentials.ts";
import { createWorkflowRuns } from "./persistence/workflow-runs.ts";
import { readLocalSession } from "./filesystem/local-session.ts";
import { createProjectMcp } from "./interfaces/mcp-project.ts";
import { createWorkspaceMcp } from "./interfaces/mcp-workspace.mjs";

async function main() {
  const { values } = parseArgs({
    options: {
      db: { type: "string" },
      project: { type: "string" },
      run: { type: "string" },
      lease: { type: "string" },
      "http-port": { type: "string" },
      "credential-file": { type: "string" },
      workspace: { type: "boolean" },
      server: { type: "string" },
      help: { type: "boolean" },
    },
  });
  if (values.help) {
    console.log(
      "SDD MCP\n  --workspace     Local workspace ticket tools (stdio; uses SDD_WORKSPACE/SDD_DB)\n  --credential-file FILE [--server URL]     Project tools (stdio)\n  --db FILE --project ID --run ID [--lease ID] [--http-port PORT]     Run tools",
    );
    return;
  }
  if (values.workspace) {
    const otherOptions = ["credential-file", "db", "project", "run", "lease", "http-port", "server"];
    if (otherOptions.some((option) => values[option] !== undefined))
      throw new Error("Workspace MCP cannot be combined with project or run options");
    const db = openDb();
    try {
      const server = createWorkspaceMcp(db);
      server.server.onclose = () => db.close();
      await server.connect(new StdioServerTransport());
    } catch (error) {
      db.close();
      throw error;
    }
    return;
  }
  if (values["credential-file"]) {
    if (values.db || values.project || values.run || values.lease || values["http-port"])
      throw new Error("Project and run MCP options are mutually exclusive");
    const session = readLocalSession(values["credential-file"]);
    const server = createProjectMcp(values.server ?? "http://127.0.0.1:8765", session);
    await server.connect(new StdioServerTransport());
    return;
  }
  if (values.server) throw new Error("The server option requires a project credential file");
  const projectId = id.parse(values.project);
  const runId = id.parse(values.run);
  const leaseId = id.optional().parse(values.lease);
  const httpPort =
    values["http-port"] === undefined
      ? undefined
      : z
          .string()
          .regex(/^\d{1,5}$/)
          .transform(Number)
          .pipe(z.int().min(0).max(65535))
          .parse(values["http-port"]);
  const token = process.env.SDD_MCP_TOKEN;
  if (!token) throw new Error("missing credential");
  const db = openDb(values.db);
  try {
    const credentials = createMachineCredentials(db);
    const actor = credentials.authenticate(token, projectId, "project.read");
    if (!actor) throw new Error("invalid credential");
    let artifacts;
    const createServer = bindWorkflowMcp(
      createWorkflowRuns(db),
      credentials,
      {
        graph: createKnowledgeGraph(db),
        retrieve: createKnowledgeRetrieval(db),
        artifacts: () =>
          (artifacts ??= createArtifacts(db, createArtifactBlobs(join(dirname(db.location()), "sdd-artifacts")))),
      },
      actor,
      { projectId, runId, leaseId },
      (tool, status, correlationId) =>
        recordAudit(db, {
          action: `sdd.mcp.${tool}`,
          status,
          actor: actor.id,
          detail: { projectId, runId, correlationId },
        }),
    );
    if (httpPort !== undefined) {
      await serveWorkflowMcpHttp(
        httpPort,
        createServer,
        (bearer) => credentials.authenticate(bearer, projectId, "project.read")?.credentialId === actor.credentialId,
        () => db.close(),
      );
      return;
    }
    const server = createServer();
    server.server.onclose = () => db.close();
    await server.connect(new StdioServerTransport());
  } catch (error) {
    db.close();
    throw error;
  }
}

try {
  await main();
} catch {
  console.error("Unable to start SDD MCP for the selected workspace, project or run.");
  process.exitCode = 2;
}
