import type { DatabaseSync } from "node:sqlite";
import { dirname, join } from "node:path";
import { recordAudit } from "../../server/security/audit.ts";
import { hashJson } from "../application/content-hash.ts";
import { agentTicketHash } from "../application/approve-agent-ticket.ts";
import { localDeliveryInput, localDeliveryRecord } from "../contracts/artifacts.ts";
import { agentTicket, executableTicket, id, type revisionRef } from "../contracts/v0.ts";
import type { z } from "zod";
import { createArtifactBlobs } from "../filesystem/artifact-blobs.ts";
import { createArtifacts } from "../persistence/artifacts.ts";
import { localDeliveryExecutor } from "../persistence/local-delivery.ts";
import { createLocalHumanCredentials } from "../persistence/local-human-credentials.ts";
import { createLocalProjectAuthority } from "../persistence/local-project-authority.ts";
import { createLocalWorkflowWorker } from "../persistence/local-workflow-worker.ts";
import { createMachineCredentials } from "../persistence/machine-credentials.ts";
import { createProjectConfigStore } from "../persistence/project-config.ts";
import { createGitObservationStore, modulesForGitPaths } from "../persistence/git-observations.ts";
import { createGitWorktreeStore } from "../persistence/git-worktrees.ts";
import { inspectGitWorktree, verifyGitDelivery } from "../filesystem/git-delivery.ts";
import { createKnowledgeEntityStore } from "../persistence/knowledge-entities.ts";
import { createKnowledgeProvenanceStore } from "../persistence/knowledge-provenance.ts";
import { writeTransaction } from "../persistence/transaction.ts";
import { createWorkflowRuns } from "../persistence/workflow-runs.ts";

export async function deliverLocalRun(
  db: DatabaseSync,
  workspace: string,
  session: { projectId: string; token: string },
  run: unknown,
  options: unknown,
  signal?: AbortSignal,
) {
  const runId = id.parse(run);
  const input = localDeliveryInput.parse(options);
  const project = session.projectId;
  const location = db.location();
  if (!location) throw new Error("Local delivery requires a persistent workspace");
  const humans = createLocalHumanCredentials(db);
  const authority = createLocalProjectAuthority(db);
  const machines = createMachineCredentials(db);
  const artifacts = createArtifacts(db, createArtifactBlobs(join(dirname(location), "sdd-artifacts")));
  const workflow = createWorkflowRuns(db, undefined, artifacts);
  const configurations = createProjectConfigStore(db);
  const observations = createGitObservationStore(db);
  const entities = createKnowledgeEntityStore(db);
  const provenance = createKnowledgeProvenanceStore(db);
  const worktrees = createGitWorktreeStore(db);
  const approvedDraft = db.prepare(`
    SELECT execution.document AS executable, review.document AS draft
    FROM sdd_executable_tickets execution
    JOIN sdd_agent_ticket_reviews review
      ON review.project_id = execution.project_id AND review.ticket_id = execution.ticket_id
      AND review.revision = execution.revision AND review.content_hash = execution.content_hash
    WHERE execution.project_id = ? AND execution.id = ?
  `);
  const priorRecord = db.prepare(`
    SELECT event.payload FROM sdd_workflow_events event
    JOIN sdd_workflow_runs run ON run.id = event.run_id
    WHERE run.project_id = ? AND run.id = ? AND json_type(event.payload, '$.localDelivery') = 'object'
    ORDER BY event.sequence DESC LIMIT 1
  `);
  function authenticate() {
    const actor = humans.authenticate(session.token);
    if (!actor || actor.projectId !== project || !authority.authorize(actor.id, project, "delivery.approve"))
      throw new Error("Local Git delivery requires a current delivery approver session");
    if (input.implementations.length && !authority.authorize(actor.id, project, "knowledge.confirm"))
      throw new Error("Implementation associations require knowledge confirmation permission");
    return actor;
  }

  function requireApprovedAssociations(executableRef: z.output<typeof revisionRef>) {
    if (!input.implementations.length) return;
    const row = approvedDraft.get(project, executableRef.id);
    if (!row) throw new Error("The approved draft is unavailable for implementation associations");
    const approved = executableTicket.parse(JSON.parse(String(row.executable)));
    const draft = agentTicket.parse(JSON.parse(String(row.draft)).artifact);
    if (
      hashJson(approved.ref) !== hashJson(executableRef) ||
      hashJson(approved.approvedAgentTicket) !== hashJson(draft.ref) ||
      agentTicketHash(draft) !== draft.ref.contentHash ||
      input.implementations.some(
        ({ intent }) => !draft.graphReferences.some((ref) => hashJson(ref) === hashJson(intent)),
      )
    )
      throw new Error("Implementation associations must reference the approved AgentTicket's exact graph inputs");
    const configuration = configurations.get(approved.configuration);
    const repository = configuration?.manifest.repositories.find(({ id }) => id === input.repository);
    for (const { implementation, intent } of input.implementations) {
      const entity = entities.get(project, intent.id);
      if (
        !repository ||
        (implementation !== repository.id &&
          !repository.modulePaths?.some(({ module }) => module === implementation)) ||
        !entity ||
        !["requirement", "decision", "invariant", "specification"].includes(entity.kind) ||
        hashJson(entity.ref) !== hashJson(intent) ||
        entity.sources?.some((source) => !provenance.isCurrentVisible(project, source))
      )
        throw new Error("Implementation associations require configured code and a current visible intent revision");
    }
    return repository;
  }
  function recorded(actorId: string) {
    const row = priorRecord.get(project, runId);
    if (!row) return undefined;
    const result = localDeliveryRecord.parse(JSON.parse(String(row.payload)).localDelivery);
    const { binding, verificationEvidence } = result.delivery;
    if (
      binding.repository !== input.repository ||
      binding.commit !== input.commit ||
      verificationEvidence !== input.verificationEvidence ||
      hashJson(result.delivery.implementations ?? []) !== hashJson(input.implementations)
    )
      throw new Error("The run has already recorded different delivery inputs");
    const stored = artifacts.read(actorId, project, result.artifact);
    if (hashJson(JSON.parse(Buffer.from(stored.bytes).toString("utf8"))) !== hashJson(result.delivery))
      throw new Error("Recorded Git delivery artifact does not match the audit event");
    return result;
  }

  const issued = writeTransaction(db, () => {
    const actor = authenticate();
    const previous = recorded(actor.id);
    if (previous) return { previous };
    const { proof, evidenceId } = workflow.deliveryTarget(actor.id, project, runId);
    if (
      proof.repository !== input.repository ||
      proof.commit !== input.commit ||
      evidenceId !== input.verificationEvidence ||
      !proof.executable ||
      !proof.baseCommit
    )
      throw new Error("Requested delivery does not match the approved verification receipt");
    const mapped = requireApprovedAssociations(proof.executable);
    if (mapped) {
      const prepared = worktrees.get(project, runId, mapped.id);
      const checkout = prepared && inspectGitWorktree(workspace, mapped.path, prepared);
      verifyGitDelivery(checkout ? checkout.path : workspace, checkout ? "." : mapped.path, proof, (paths) => {
        const modules = modulesForGitPaths(mapped, paths);
        if (
          !paths.length ||
          input.implementations.some(
            ({ implementation }) => implementation !== mapped.id && !modules.has(implementation),
          )
        )
          throw new Error("An implementation association refers to code outside the verified diff");
      });
    }
    const actorId = `${project}:local-deliverer`;
    const existing = db.prepare("SELECT kind FROM sdd_local_actors WHERE id = ?").get(actorId);
    if (!existing) authority.createActor({ id: actorId, kind: "runner" });
    else if (existing.kind !== "runner") throw new Error("Local delivery runner identity is unavailable");
    const credential = machines.issue({
      actorId,
      projectId: project,
      actions: ["workflow.execute", "evidence.verify"],
      expiresAt: new Date(Date.now() + 10 * 60_000).toISOString(),
    });
    recordAudit(db, {
      action: "sdd.delivery.session",
      status: "succeeded",
      actor: actor.id,
      detail: { projectId: project, runId, runnerId: actorId },
    });
    return { actorId, credential };
  });
  if (issued.previous) return issued.previous;
  try {
    const principal = {
      id: issued.actorId,
      kind: "runner" as const,
      credentialId: issued.credential.id,
    };
    const worker = createLocalWorkflowWorker(
      db,
      workspace,
      project,
      principal,
      artifacts,
      new Map([
        ["deliver-approved-work", localDeliveryExecutor(workspace, principal, artifacts, configurations.get, input)],
      ]),
      undefined,
      { runId, action: "deliver-approved-work" },
      (record) => {
        const actor = authenticate();
        const { delivery, artifact } = record;
        const { binding } = delivery;
        if (hashJson(delivery.implementations ?? []) !== hashJson(input.implementations))
          throw new Error("The delivered implementation associations changed");
        requireApprovedAssociations(binding.executable);
        const config = configurations.get(delivery.configuration);
        const repo = config?.manifest.repositories.find(({ id }) => id === binding.repository);
        if (!repo || config?.ref.id !== project)
          throw new Error("The delivered repository is unavailable in its pinned configuration");
        const result = observations.record(project, actor.id, repo, {
          repository: binding.repository,
          workItem: delivery.workItem,
          configuration: delivery.configuration,
          baseCommit: binding.baseCommit,
          commit: binding.commit,
          diffHash: binding.diffHash,
          paths: delivery.paths,
          delivery: {
            runId: delivery.runId,
            artifact,
            branch: delivery.branch,
            executable: binding.executable,
            verificationEvidence: delivery.verificationEvidence,
            ...(delivery.implementations?.length && {
              implementations: delivery.implementations,
            }),
          },
        });
        return {
          source: result.source.snapshot.ref,
          touches: result.touches,
          ...(result.implements && { implements: result.implements }),
        };
      },
    );
    await worker(signal);
    const result = recorded(authenticate().id);
    if (!result) throw new Error("The local Git delivery was not recorded");
    return result;
  } finally {
    machines.revoke(issued.credential.id, project);
  }
}
