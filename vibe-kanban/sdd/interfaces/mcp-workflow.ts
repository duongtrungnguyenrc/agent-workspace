import { randomUUID } from "node:crypto";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { redactSensitiveValue } from "../../server/gateway/security.ts";
import {
  knowledgeLookupInput,
  knowledgeRetrievalInput,
  localGraphInput,
} from "../contracts/knowledge.ts";
import type { createKnowledgeRetrieval } from "../persistence/knowledge-retrieval.ts";
import type { createKnowledgeGraph } from "../persistence/knowledge-graph.ts";
import type { createArtifacts } from "../persistence/artifacts.ts";
import { id, revisionRef, workflowKnowledgeTool } from "../contracts/v0.ts";
import { runtimeOutputs } from "../contracts/workflow-runtime.ts";
import type {
  createMachineCredentials,
  machinePrincipal,
} from "../persistence/machine-credentials.ts";
import type { createWorkflowRuns } from "../persistence/workflow-runs.ts";

type Machine = z.infer<typeof machinePrincipal>;

export function bindWorkflowMcp(
  workflow: ReturnType<typeof createWorkflowRuns>,
  credentials: ReturnType<typeof createMachineCredentials>,
  knowledge: {
    retrieve: ReturnType<typeof createKnowledgeRetrieval>;
    graph: ReturnType<typeof createKnowledgeGraph>;
    artifacts: () => ReturnType<typeof createArtifacts>;
  },
  actor: Machine,
  scope: { projectId: string; runId: string; leaseId?: string },
  audit: (
    tool: string,
    status: "requested" | "succeeded" | "rejected",
    correlationId: string,
  ) => void,
) {
  const inspect = () =>
    workflow.inspectMachine(actor, scope.projectId, scope.runId, scope.leaseId);
  const initial = inspect();
  return function createServer() {
    const server = new McpServer({ name: "sdd-workflow", version: "0.1.0" });

    function safe(tool: string, action: () => object) {
      const correlationId = randomUUID();
      try {
        audit(tool, "requested", correlationId);
        const result = JSON.stringify(redactSensitiveValue(action()));
        if (Buffer.byteLength(result) > 64 * 1024)
          throw new Error("MCP result exceeds its byte limit");
        audit(tool, "succeeded", correlationId);
        return {
          _meta: { correlationId },
          content: [{ type: "text" as const, text: result }],
        };
      } catch {
        try {
          audit(tool, "rejected", correlationId);
        } catch {
          /* The response stays redacted. */
        }
        return {
          isError: true,
          content: [
            {
              type: "text" as const,
              text: JSON.stringify({
                error: {
                  code: "workflow_request_rejected",
                  correlationId,
                },
              }),
            },
          ],
        };
      }
    }
    const empty = z.strictObject({});
    server.registerTool(
      "workflow_status",
      {
        description:
          "Read the state of the workflow run assigned to this session.",
        inputSchema: empty,
        annotations: { readOnlyHint: true },
      },
      () =>
        safe("workflow_status", () => {
          const {
            canSubmit: _canSubmit,
            knowledgeTools: _knowledgeTools,
            ...run
          } = inspect();
          return run;
        }),
    );
    server.registerTool(
      "workflow_current",
      {
        description:
          "Read the current step and checkpoint of the assigned run.",
        inputSchema: empty,
        annotations: { readOnlyHint: true },
      },
      () =>
        safe("workflow_current", () => {
          const current = inspect();
          return {
            step: current.step,
            ordinal: current.ordinal,
            version: current.version,
            state: current.state,
            canSubmit: initial.canSubmit && current.canSubmit,
          };
        }),
    );

    type KnowledgeTool = z.output<typeof workflowKnowledgeTool>;
    type ReadScope = Parameters<
      Parameters<typeof workflow.readKnowledge>[4]
    >[0];
    function knowledgeTool<S extends z.ZodRawShape>(
      name: KnowledgeTool,
      description: string,
      schema: z.ZodObject<S>,
      query: (
        request: z.output<typeof schema>,
        authorized: ReadScope,
      ) => object,
    ) {
      if (!initial.knowledgeTools.includes(name)) return;
      server.registerTool<z.ZodObject<{}>, z.ZodObject<S>>(
        name,
        {
          description,
          inputSchema: schema,
          annotations: { readOnlyHint: true },
        },
        (input) =>
          safe(name, () =>
            workflow.readKnowledge(actor, scope, initial, name, (authorized) =>
              query(schema.parse(input), authorized),
            ),
          ),
      );
    }

    knowledgeTool(
      "space_search",
      "Retrieve ranked knowledge and exact citations for the assigned project.",
      knowledgeRetrievalInput.omit({ graph: true }),
      (request, { project, limits }) =>
        knowledge.retrieve.inSnapshot(project, {
          ...request,
          limit: Math.min(request.limit, limits.maxResults),
        }),
    );
    knowledgeTool(
      "space_get",
      "Read an exact visible knowledge revision in the assigned project.",
      knowledgeLookupInput,
      (request, { project }) => {
        const result = knowledge.retrieve.lookup(project, request);
        if (!result) throw new Error("Knowledge revision is unavailable");
        return result;
      },
    );
    knowledgeTool(
      "artifact_get",
      "Read verified artifact metadata from the current workflow run.",
      revisionRef,
      (request, { project, runId, ordinal }) =>
        knowledge
          .artifacts()
          .inspectRunArtifact(project, runId, ordinal, request),
    );
    knowledgeTool(
      "evidence_get",
      "Read scoped evidence, its trust label, and the verified artifact reference.",
      z.strictObject({ id }),
      (request, { project, runId, ordinal }) =>
        knowledge
          .artifacts()
          .inspectRunEvidence(project, runId, ordinal, request.id),
    );
    knowledgeTool(
      "space_neighbors",
      "Traverse allowed knowledge relationships within the assigned project.",
      localGraphInput.omit({ asOf: true }),
      (request, { project, limits }) =>
        knowledge.graph.traverseSnapshot(project, {
          ...request,
          depth: Math.min(request.depth, limits.maxDepth),
          includeInferred: request.includeInferred && limits.includeInferred,
          limit: Math.min(request.limit, limits.maxResults),
        }),
    );
    knowledgeTool(
      "space_brief",
      "Read the pinned context for the assigned run.",
      empty,
      (_request, { context }) => {
        if (!context) throw new Error("A visible Context Bundle is required");
        return context;
      },
    );
    knowledgeTool(
      "space_rules_for",
      "Read the assigned run's mandatory context, conflicts, and missing inputs.",
      empty,
      (_request, { context }) => {
        if (!context) throw new Error("A visible Context Bundle is required");
        return {
          bundle: context.ref,
          mandatory: context.mandatory,
          invariantMatrix: context.invariantMatrix,
          conflicts: context.potentialConflicts,
          missing: context.missing,
        };
      },
    );

    if (initial.canSubmit && scope.leaseId) {
      const leaseId = scope.leaseId;
      server.registerTool(
        "workflow_submit",
        {
          description:
            "Submit outputs for the automatic step leased to this session.",
          inputSchema: z.strictObject({
            requestId: id.max(128),
            outputs: runtimeOutputs,
          }),
          annotations: { idempotentHint: true },
        },
        ({ requestId, outputs }) =>
          safe("workflow_submit", () => {
            if (
              !credentials.canAct(actor, scope.projectId, "project.read") ||
              Buffer.byteLength(JSON.stringify(outputs)) > 64 * 1024
            ) {
              throw new Error(
                "Workflow submission is unauthorized or too large",
              );
            }
            return workflow.complete(
              actor,
              {
                runId: scope.runId,
                leaseId,
                requestId,
                result: { kind: "success", outputs },
              },
              {
                projectId: scope.projectId,
                ordinal: initial.ordinal,
                version: initial.version,
              },
            );
          }),
      );
    }
    return server;
  };
}
