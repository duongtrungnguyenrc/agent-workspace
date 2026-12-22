import { createKnowledgeAssertionStore } from "../sdd/persistence/knowledge-assertions.ts";
import { defaultProjectId, loadProjectConfig } from "../sdd/filesystem/project-config.ts";
import { readExecutionHead } from "../sdd/filesystem/git-delivery.ts";
import { createLocalDiagnostics } from "../sdd/persistence/local-diagnostics.ts";
import { createSourceImports } from "../sdd/persistence/source-imports.ts";
import { createSourceChanges } from "../sdd/persistence/source-changes.ts";
import { createArtifactBlobs } from "../sdd/filesystem/artifact-blobs.ts";
import { createArtifacts } from "../sdd/persistence/artifacts.ts";
import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import express, { Router, type ErrorRequestHandler, type Request, type RequestHandler } from "express";
import { z } from "zod";
import { createLocalApi, LocalApiError } from "../sdd/application/local-api.ts";
import { localRoutes, localTimelineQuery } from "../sdd/contracts/local-api.ts";
import { id } from "../sdd/contracts/v0.ts";
import { createAgentTicketReviewStore } from "../sdd/persistence/agent-ticket-reviews.ts";
import { createKnowledgeRetrieval } from "../sdd/persistence/knowledge-retrieval.ts";
import { createKnowledgeGraph } from "../sdd/persistence/knowledge-graph.ts";
import { createKnowledgeEntityStore } from "../sdd/persistence/knowledge-entities.ts";
import { createKnowledgeProvenanceStore } from "../sdd/persistence/knowledge-provenance.ts";
import { createLocalHumanCredentials } from "../sdd/persistence/local-human-credentials.ts";
import { createLocalProjectAuthority } from "../sdd/persistence/local-project-authority.ts";
import { createProjectConfigStore } from "../sdd/persistence/project-config.ts";
import { createWorkflowRuns } from "../sdd/persistence/workflow-runs.ts";
import { containsSensitiveKey, redactSensitiveValue } from "./security/redaction.ts";
import { isLoopbackHost } from "./security/config.ts";

const statusFor = {
  invalid_input: 400,
  unauthenticated: 401,
  forbidden: 403,
  not_found: 404,
  conflict: 409,
  internal: 500,
};

function isLocalRequest(request: Request) {
  const remote = request.socket.remoteAddress?.replace(/^::ffff:/, "");
  if (!remote || !isLoopbackHost(remote) || !request.headers.host) return false;
  try {
    const host = new URL(`http://${request.headers.host}`);
    return (
      isLoopbackHost(host.hostname) &&
      !host.username &&
      !host.password &&
      host.pathname === "/" &&
      !host.search &&
      !host.hash &&
      (request.headers.origin === undefined || request.headers.origin === host.origin)
    );
  } catch {
    return false;
  }
}

function hasInlineSecret(value: unknown): boolean {
  if (typeof value === "string") return redactSensitiveValue(value) !== value;
  return !!value && typeof value === "object" && Object.values(value).some(hasInlineSecret);
}

// Only fixed domain messages are exposed. Driver exceptions, payloads, and
// arbitrary error text remain outside the response.
const conflicts = new Set([
  "Evidence does not match the requested repository, commit, diff, context, environment, or revisions",
  "Project configuration is invalid or its content hash does not match",
  "Configuration revision must advance for changed content",
  "A workflow revision cannot be reused for changed content",
  "Only a staged, validated configuration can be activated",
  "Active configuration has changed",
  "Draft revisions must advance within the same project",
  "Workflow request key was reused with different input",
  "An active workflow and exact Work Item revision are required",
  "Workflow approval checkpoint has changed",
  "The review deadline has expired",
  "The Context Bundle changed since review began",
  "Draft promotion requires approval of the reviewed Context Bundle",
  "The draft no longer matches the reviewed revision",
  "Policy or configuration changed since review began",
  "The draft is not awaiting review",
  "Delivery approval requires the ExecutableTicket used for this run",
  "The verified Git commit must be approved before delivery review",
  "Workflow conflict has changed",
  "Conflict resolution requires a revised claim",
  "The claim subject or source is unavailable for confirmation",
  "The assertion revision has changed",
  "The revised claim must reconcile the reviewed values",
  "Conflict resolution requires approval at the clarification checkpoint",
  "Effect approval requires an active Context Session and approved ExecutableTicket",
  "An active Context Session and exact approved ExecutableTicket are required",
  "Workflow cancellation checkpoint has changed",
  "Outputs must match the pinned workflow step",
  "The runtime assigns the ExecutableTicket output",
]);

const workspaceOperations = new Set<keyof typeof localRoutes>([
  "status",
  "reviewInbox",
  "inspectWorkItem",
  "workflowNotifications",
  "acknowledgeWorkflowNotification",
  "listSourceChanges",
  "sourceChangeAttention",
  "resolveSourceChange",
  "inspectSource",
  "retrieveKnowledge",
  "lookupKnowledge",
  "listKnowledgeProposals",
  "resolveKnowledgeProposal",
  "traverseKnowledge",
  "knowledgeOverview",
  "inspectRunReview",
  "inspectRun",
  "inspectPriorDraft",
  "inspectRunEvidence",
  "replayRunContext",
  "answerRun",
  "feedbackRunConflict",
]);

export function createLocalSddRouters(db: DatabaseSync, artifactDirectory: string, workspace: string) {
  const artifacts = createArtifacts(db, createArtifactBlobs(artifactDirectory));
  const credentials = createLocalHumanCredentials(db);
  const service = createLocalApi({
    diagnostics: createLocalDiagnostics(db),
    credentials,
    authority: createLocalProjectAuthority(db),
    config: createProjectConfigStore(db),
    entities: createKnowledgeEntityStore(db),
    assertions: createKnowledgeAssertionStore(db),
    provenance: createKnowledgeProvenanceStore(db),
    sources: createSourceImports(db),
    changes: createSourceChanges(db),
    workflow: createWorkflowRuns(db, undefined, artifacts, (path, prepared) =>
      readExecutionHead(workspace, path, prepared),
    ),
    graph: createKnowledgeGraph(db),
    retrieve: createKnowledgeRetrieval(db),
    artifacts,
    reviews: createAgentTicketReviewStore(db),
  });
  type Actor = NonNullable<ReturnType<typeof credentials.workspaceOwner>> & { credentialId?: string };
  const projectRouter = Router();
  const workspaceRouter = Router();
  let configuredProject: string | undefined;
  const existingProjects = db.prepare("SELECT id FROM sdd_projects ORDER BY id LIMIT 2");
  const existingProject = db.prepare("SELECT 1 FROM sdd_projects WHERE id = ?");

  const requireLoopback: RequestHandler = (req, res, next) => {
    res.set("Cache-Control", "no-store");
    res.locals.correlationId = randomUUID();
    res.set("X-Correlation-Id", res.locals.correlationId);
    if (!isLocalRequest(req)) {
      throw new LocalApiError("forbidden", "The local API requires a loopback address and matching Origin");
    }
    next();
  };

  projectRouter.use(requireLoopback, (req, res, next) => {
    const authorization = req.headers.authorization?.match(/^Bearer (sddh_[A-Za-z0-9_-]{43})$/);
    const actor = authorization && service.authenticate(authorization[1]);
    if (!actor) {
      res.set("WWW-Authenticate", "Bearer");
      throw new LocalApiError("unauthenticated", "A current SDD local credential is required");
    }
    res.locals.actor = actor;
    next();
  });

  workspaceRouter.use(requireLoopback, (req, res, next) => {
    // Browser requests must use the workspace origin, including read-only POSTs.
    if (req.headers["sec-fetch-site"] === "cross-site" || (req.method === "POST" && !req.headers.origin)) {
      throw new LocalApiError("forbidden", "SDD Review requires a same-origin browser request");
    }
    if (!configuredProject) {
      const config = loadProjectConfig(workspace, true);
      const projects = existingProjects.all().map((row) => String(row.id));
      if (config.bundle) {
        const configured = config.bundle.manifest.project.id;
        if (projects.length && !existingProject.get(configured)) {
          throw new LocalApiError(
            "conflict",
            "The configured project differs from the project already in this workspace.",
          );
        }
        configuredProject = configured;
      } else {
        const missing = config.diagnostics.some(({ message }) => message === "No .sdd/ workspace found");
        if (!missing) {
          throw new LocalApiError(
            "conflict",
            "The workspace project configuration is invalid. Run pnpm sdd validate-config.",
          );
        }
        if (projects.length > 1) {
          throw new LocalApiError(
            "conflict",
            "This workspace has multiple projects. Configure its project in .sdd/project.yaml.",
          );
        }
        configuredProject = projects[0] ?? defaultProjectId(workspace);
      }
    }
    const actor = credentials.workspaceOwner(configuredProject);
    if (!actor) throw new LocalApiError("forbidden", "The local workspace owner is unavailable");
    res.locals.actor = actor;
    res.locals.project = configuredProject;
    next();
  });

  const projectJson = express.json({ limit: "1mb" });
  const bundleJson = express.json({ limit: "10mb" });

  function register(name: keyof typeof localRoutes, handler: (actor: Actor, project: string, req: Request) => unknown) {
    const definition = localRoutes[name];
    const route: RequestHandler = (req, res) => {
      const actor: Actor = res.locals.actor;
      const project = res.locals.project ?? id.parse(req.params.projectId);

      if (containsSensitiveKey(req.body) || hasInlineSecret(req.body)) {
        throw new LocalApiError("invalid_input", "Use credential references instead of inline secrets");
      }

      const response = definition.output.safeParse(handler(actor, project, req));

      if (!response.success) throw new Error("Local API response violated its contract");

      res.json(response.data);
    };
    const parsers = "body" in definition ? ["large" in definition ? bundleJson : projectJson] : [];
    projectRouter[definition.method](definition.path, ...parsers, route);
    if (workspaceOperations.has(name)) {
      const path = definition.path.slice("/:projectId".length) || "/";
      workspaceRouter[definition.method](path, ...parsers, route);
    }
  }

  register("importSource", (actor, project, req) => service.importSource(actor, project, req.body));
  register("inspectSource", (actor, project, req) => service.inspectSource(actor, project, req.body));
  register("listSourceChanges", (actor, project, req) => service.listSourceChanges(actor, project, req.query));
  register("workflowNotifications", (actor, project, req) => service.workflowNotifications(actor, project, req.query));
  register("acknowledgeWorkflowNotification", (actor, project, req) =>
    service.acknowledgeWorkflowNotification(actor, project, req.body),
  );
  register("conflictFeedbackReport", (actor, project, req) => service.conflictFeedbackReport(actor, project, req.body));
  register("sourceChangeAttention", (actor, project) => service.sourceChangeAttention(actor, project));
  register("resolveSourceChange", (actor, project, req) =>
    service.resolveSourceChange(actor, project, id.parse(req.params.changeId), req.body),
  );
  register("inspectArtifact", (actor, project, req) => service.inspectArtifact(actor, project, req.body));
  register("verifyEvidence", (actor, project, req) => service.verifyEvidence(actor, project, req.body));
  register("confirmClaim", (actor, project, req) => service.confirmClaim(actor, project, req.body));
  register("confirmDecisionLink", (actor, project, req) => service.confirmDecisionLink(actor, project, req.body));
  register("searchKnowledge", (actor, project, req) => service.searchKnowledge(actor, project, req.query));
  register("retrieveKnowledge", (actor, project, req) => service.retrieveKnowledge(actor, project, req.body));
  register("lookupKnowledge", (actor, project, req) => service.lookupKnowledge(actor, project, req.body));
  register("proposeClaim", (actor, project, req) => service.proposeClaim(actor, project, req.body));
  register("proposeLink", (actor, project, req) => service.proposeLink(actor, project, req.body));
  register("listKnowledgeProposals", (actor, project) => service.listKnowledgeProposals(actor, project));
  register("resolveKnowledgeProposal", (actor, project, req) =>
    service.resolveKnowledgeProposal(actor, project, req.body),
  );
  register("knowledgeOverview", (actor, project) => service.knowledgeOverview(actor, project));
  register("traverseKnowledge", (actor, project, req) => service.traverseKnowledge(actor, project, req.body));
  register("status", (actor, project) => service.status(actor, project));
  register("diagnostics", (actor, project) => service.diagnostics(actor, project));
  register("logout", (actor, project) => {
    if (!actor.credentialId) throw new LocalApiError("unauthenticated", "A current SDD local credential is required");
    return service.logout({ ...actor, credentialId: actor.credentialId }, project);
  });
  register("stageConfig", (actor, project, req) => service.stageConfig(actor, project, req.body));
  register("activateConfig", (actor, project, req) => service.activateConfig(actor, project, req.body));
  register("createWorkItem", (actor, project, req) => service.createWorkItem(actor, project, req.body));
  register("stageDraft", (actor, project, req) => service.stageDraft(actor, project, req.body));
  register("approveDraft", (actor, project, req) => service.approveDraft(actor, project, req.body));
  register("inspectWorkItem", (actor, project, req) => service.inspectWorkItem(actor, project, req.body));
  register("reviewInbox", (actor, project, req) => service.reviewInbox(actor, project, req.query));
  register("inspectRunReview", (actor, project, req) =>
    service.inspectRunReview(actor, project, id.parse(req.params.runId)),
  );
  register("startRun", (actor, project, req) => service.startRun(actor, project, req.body));
  register("inspectRun", (actor, project, req) =>
    service.inspectRun(actor, project, id.parse(req.params.runId), localTimelineQuery.parse(req.query).after),
  );
  register("inspectPriorDraft", (actor, project, req) =>
    service.inspectPriorDraft(actor, project, id.parse(req.params.runId), id.parse(req.params.draftId)),
  );
  register("inspectRunEvidence", (actor, project, req) =>
    service.inspectRunEvidence(actor, project, id.parse(req.params.runId), id.parse(req.params.evidenceId)),
  );
  register("inspectPolicyAudit", (actor, project, req) =>
    service.inspectPolicyAudit(actor, project, id.parse(req.params.runId), localTimelineQuery.parse(req.query).after),
  );
  register("previewRunPolicy", (actor, project, req) =>
    service.previewRunPolicy(actor, project, id.parse(req.params.runId)),
  );
  register("inspectRunContext", (actor, project, req) =>
    service.inspectRunContext(actor, project, id.parse(req.params.runId)),
  );
  register("replayRunContext", (actor, project, req) =>
    service.replayRunContext(actor, project, id.parse(req.params.runId), req.body),
  );
  register("answerRun", (actor, project, req) =>
    service.answerRun(actor, project, id.parse(req.params.runId), req.body),
  );
  register("feedbackRunConflict", (actor, project, req) =>
    service.feedbackRunConflict(actor, project, id.parse(req.params.runId), req.body),
  );
  register("cancelRun", (actor, project, req) =>
    service.cancelRun(actor, project, id.parse(req.params.runId), req.body),
  );
  const notFound: RequestHandler = () => {
    throw new LocalApiError("not_found", "Local API resource was not found");
  };

  const onError: ErrorRequestHandler = (error, _req, res, _next) => {
    let code: keyof typeof statusFor = "internal";
    let message = "Local request failed";
    if (error instanceof LocalApiError) {
      ({ code, message } = error);
    } else if (error instanceof z.ZodError || error?.type === "entity.parse.failed") {
      code = "invalid_input";
      message = "Invalid request body or parameters";
    } else if (error?.type === "entity.too.large") {
      res.status(413).json({
        error: {
          code: "invalid_input",
          message: "Request body exceeds the local API limit",
          correlationId: res.locals.correlationId,
        },
      });
      return;
    } else if (
      error instanceof Error &&
      [
        "Workflow notification is unavailable",
        "Artifact revision is unavailable in this project",
        "Evidence is unavailable in this project",
        "The decision link is unavailable for review",
        "The decision link endpoints are unavailable",
        "The active decision link is unavailable",
        "The current endpoints or provenance are unavailable",
      ].includes(error.message)
    ) {
      code = "not_found";
      message = error.message;
    } else if (error instanceof Error && conflicts.has(error.message)) {
      code = "conflict";
      message = error.message;
    } else if (
      error instanceof Error &&
      [
        "Actor is not authorized for this workflow operation",
        "Actor is not authorized to confirm a decision link",
        "Review is assigned to another actor",
        "Only the workflow initiator can cancel this run",
        "Project configuration management requires an authorized human administrator",
      ].includes(error.message)
    ) {
      code = "forbidden";
      message = error.message;
    }
    res.status(statusFor[code]).json({
      error: { code, message, correlationId: res.locals.correlationId },
    });
  };
  projectRouter.use(notFound, onError);
  workspaceRouter.use(notFound, onError);
  return { projectRouter, workspaceRouter };
}
