import { randomUUID } from "node:crypto";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { localRoutes } from "../contracts/local-api.ts";
import { knowledgeSearchInput } from "../contracts/knowledge.ts";
import { id } from "../contracts/v0.ts";
import { createLocalHttpClient, LocalClientError } from "./local-http-client.ts";
import { fitMcpPayload } from "./mcp-payload.ts";

const empty = z.strictObject({});
const page = z.strictObject({ offset: z.int().min(0).max(10_000).optional() });
const run = z.strictObject({ runId: id });
const timeline = run.extend({ after: z.int().min(0).max(Number.MAX_SAFE_INTEGER).optional() });
const replay = run.extend({ reference: localRoutes.replayRunContext.body });

export function createProjectMcp(url: string, session: { projectId: string; token: string }) {
  const call = createLocalHttpClient(url, session);
  const server = new McpServer({ name: "sdd-project", version: "0.1.0" });

  function register<S extends z.ZodRawShape>(
    name: string,
    description: string,
    schema: z.ZodObject<S>,
    route: keyof typeof localRoutes,
    options?: {
      params?: (input: z.output<typeof schema>) => Record<string, string>;
      query?: (input: z.output<typeof schema>) => URLSearchParams;
      body?: (input: z.output<typeof schema>) => unknown;
    },
  ) {
    const definition = localRoutes[route];
    const readOnly = ![
      "createWorkItem",
      "importSource",
      "stageDraft",
      "startRun",
      "cancelRun",
      "acknowledgeWorkflowNotification",
      "proposeClaim",
      "proposeLink",
    ].includes(route);

    server.registerTool<z.ZodObject<{}>, z.ZodObject<S>>(
      name,
      {
        description,
        inputSchema: schema,
        annotations: {
          readOnlyHint: readOnly,
          destructiveHint: route === "cancelRun" || route === "importSource",
          openWorldHint: false,
        },
      },
      async (raw) => {
        const correlationId = randomUUID();
        try {
          const input = schema.parse(raw);
          const params = options?.params?.(input) ?? {};
          const path = definition.path
            .slice("/:projectId".length)
            .replace(/:(\w+)/g, (_, key: string) => encodeURIComponent(id.parse(params[key])));
          const query = options?.query?.(input)?.toString();
          const body = definition.method === "post" ? (options?.body ? options.body(input) : input) : undefined;
          if (body !== undefined && Buffer.byteLength(JSON.stringify(body)) > 1024 * 1024)
            throw new Error("MCP input exceeds its byte limit");
          const result = definition.output.parse(
            await call(definition.method === "get" ? "GET" : "POST", query ? `${path}?${query}` : path, body),
          );
          const text = fitMcpPayload(result, 64 * 1024);
          return { _meta: { correlationId }, content: [{ type: "text" as const, text }] };
        } catch (error) {
          const failure =
            error instanceof LocalClientError
              ? { code: error.detail.code, correlationId: error.detail.correlationId }
              : { code: "project_request_rejected", correlationId };
          return { isError: true, content: [{ type: "text" as const, text: JSON.stringify({ error: failure }) }] };
        }
      },
    );
  }

  register("project_status", "Read the bound project and active configuration.", empty, "status");
  register("project_diagnostics", "Read blocked work, review queues and worker health.", empty, "diagnostics");
  register(
    "source_import",
    "Import or refresh a project source snapshot from supplied text.",
    localRoutes.importSource.body,
    "importSource",
  );
  register("source_inspect", "Read an exact visible source snapshot.", localRoutes.inspectSource.body, "inspectSource");
  register(
    "source_changes",
    "List source changes and review status.",
    page.extend({ filter: z.enum(["all", "reviewable", "open", "resolved"]).optional() }),
    "listSourceChanges",
    {
      query: ({ offset, filter }) => new URLSearchParams({ offset: String(offset ?? 0), filter: filter ?? "all" }),
    },
  );
  register("space_entities", "Find visible project entities by name.", knowledgeSearchInput, "searchKnowledge", {
    query: ({ query, kind, limit }) => new URLSearchParams({ query, limit: String(limit), ...(kind && { kind }) }),
  });
  register(
    "space_search",
    "Retrieve ranked knowledge and exact citations for the bound project.",
    localRoutes.retrieveKnowledge.body.extend({ matchMode: z.enum(["all", "any", "auto"]).default("auto") }),
    "retrieveKnowledge",
  );
  register(
    "space_neighbors",
    "Traverse typed relationships visible in the bound project.",
    localRoutes.traverseKnowledge.body,
    "traverseKnowledge",
  );
  register(
    "space_get",
    "Read an exact visible knowledge revision (entity, claim, source, or evidence) in the bound project.",
    localRoutes.lookupKnowledge.body,
    "lookupKnowledge",
  );
  register(
    "space_propose_claim",
    "Propose an inferred claim grounded in verified project provenance for human review. Agents cannot write confirmed claims.",
    localRoutes.proposeClaim.body,
    "proposeClaim",
  );
  register(
    "space_propose_link",
    "Propose an inferred relationship between two visible entities grounded in verified project provenance for human review.",
    localRoutes.proposeLink.body,
    "proposeLink",
  );
  register(
    "work_item_create",
    "Create a Work Item with exact source references.",
    localRoutes.createWorkItem.body,
    "createWorkItem",
  );
  register("proposal_stage", "Stage an Agent Ticket for human review.", localRoutes.stageDraft.body, "stageDraft");
  register(
    "workflow_start",
    "Start the configured workflow for an exact Work Item revision.",
    localRoutes.startRun.body,
    "startRun",
  );
  register("workflow_reviews", "List visible Work Items and runs awaiting review.", page, "reviewInbox", {
    query: ({ offset }) => new URLSearchParams({ offset: String(offset ?? 0) }),
  });
  register("workflow_status", "Read project workflow state and timeline.", timeline, "inspectRun", {
    params: ({ runId }) => ({ runId }),
    query: ({ after }) => new URLSearchParams({ after: String(after ?? 0) }),
  });
  register("space_brief", "Read a project's run context and revision pins.", run, "inspectRunContext", {
    params: ({ runId }) => ({ runId }),
  });
  register("context_replay", "Inspect a historical Context Bundle and stale sources.", replay, "replayRunContext", {
    params: ({ runId }) => ({ runId }),
    body: ({ reference }) => reference,
  });
  register("workflow_review", "Read proposal, verification and delivery review state.", run, "inspectRunReview", {
    params: ({ runId }) => ({ runId }),
  });
  register("workflow_notifications", "List project workflow notifications.", page, "workflowNotifications", {
    query: ({ offset }) => new URLSearchParams({ offset: String(offset ?? 0) }),
  });
  register(
    "artifact_get",
    "Inspect the metadata of an exact visible artifact.",
    localRoutes.inspectArtifact.body,
    "inspectArtifact",
  );
  register(
    "evidence_get",
    "Read evidence bound to a project workflow run.",
    run.extend({ evidenceId: id }),
    "inspectRunEvidence",
    {
      params: ({ runId, evidenceId }) => ({ runId, evidenceId }),
    },
  );
  register(
    "workflow_cancel",
    "Cancel a run at its exact current checkpoint when authorized.",
    localRoutes.cancelRun.body,
    "cancelRun",
    {
      params: ({ runId }) => ({ runId }),
    },
  );
  register(
    "notification_acknowledge",
    "Acknowledge a notification for the credential's actor.",
    localRoutes.acknowledgeWorkflowNotification.body,
    "acknowledgeWorkflowNotification",
  );
  register(
    "evidence_verify",
    "Check evidence against a supplied exact binding.",
    localRoutes.verifyEvidence.body,
    "verifyEvidence",
  );
  return server;
}
