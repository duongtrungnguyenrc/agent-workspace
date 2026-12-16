import type { DatabaseSync } from "node:sqlite";
import { dirname, join } from "node:path";
import { recordAudit } from "../../server/security/audit.ts";
import { hashJson } from "../application/content-hash.ts";
import {
  localDeliveryInput,
  localDeliveryRecord,
} from "../contracts/artifacts.ts";
import { id } from "../contracts/v0.ts";
import { createArtifactBlobs } from "../filesystem/artifact-blobs.ts";
import { createArtifacts } from "../persistence/artifacts.ts";
import { localDeliveryExecutor } from "../persistence/local-delivery.ts";
import { createLocalHumanCredentials } from "../persistence/local-human-credentials.ts";
import { createLocalProjectAuthority } from "../persistence/local-project-authority.ts";
import { createLocalWorkflowWorker } from "../persistence/local-workflow-worker.ts";
import { createMachineCredentials } from "../persistence/machine-credentials.ts";
import { createProjectConfigStore } from "../persistence/project-config.ts";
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
  if (!location)
    throw new Error("Local delivery requires a persistent workspace");
  const humans = createLocalHumanCredentials(db);
  const authority = createLocalProjectAuthority(db);
  const machines = createMachineCredentials(db);
  const artifacts = createArtifacts(
    db,
    createArtifactBlobs(join(dirname(location), "sdd-artifacts")),
  );
  const workflow = createWorkflowRuns(db, undefined, artifacts);
  const priorRecord = db.prepare(`
    SELECT event.payload FROM sdd_workflow_events event
    JOIN sdd_workflow_runs run ON run.id = event.run_id
    WHERE run.project_id = ? AND run.id = ? AND json_type(event.payload, '$.localDelivery') = 'object'
    ORDER BY event.sequence DESC LIMIT 1
  `);
  function authenticate() {
    const actor = humans.authenticate(session.token);
    if (
      !actor ||
      actor.projectId !== project ||
      !authority.authorize(actor.id, project, "delivery.approve")
    )
      throw new Error(
        "Local Git delivery requires a current delivery approver session",
      );
    return actor;
  }
  function recorded(actorId: string) {
    const row = priorRecord.get(project, runId);
    if (!row) return undefined;
    const result = localDeliveryRecord.parse(
      JSON.parse(String(row.payload)).localDelivery,
    );
    const { binding, verificationEvidence } = result.delivery;
    if (
      binding.repository !== input.repository ||
      binding.commit !== input.commit ||
      verificationEvidence !== input.verificationEvidence
    )
      throw new Error("The run has already recorded different delivery inputs");
    const stored = artifacts.read(actorId, project, result.artifact);
    if (
      hashJson(JSON.parse(Buffer.from(stored.bytes).toString("utf8"))) !==
      hashJson(result.delivery)
    )
      throw new Error(
        "Recorded Git delivery artifact does not match the audit event",
      );
    return result;
  }

  const issued = writeTransaction(db, () => {
    const actor = authenticate();
    const previous = recorded(actor.id);
    if (previous) return { previous };
    const { proof, evidenceId } = workflow.deliveryTarget(
      actor.id,
      project,
      runId,
    );
    if (
      proof.repository !== input.repository ||
      proof.commit !== input.commit ||
      evidenceId !== input.verificationEvidence ||
      !proof.executable ||
      !proof.baseCommit
    )
      throw new Error(
        "Requested delivery does not match the approved verification receipt",
      );
    const actorId = `${project}:local-deliverer`;
    const existing = db
      .prepare("SELECT kind FROM sdd_local_actors WHERE id = ?")
      .get(actorId);
    if (!existing) authority.createActor({ id: actorId, kind: "runner" });
    else if (existing.kind !== "runner")
      throw new Error("Local delivery runner identity is unavailable");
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
        [
          "deliver-approved-work",
          localDeliveryExecutor(
            workspace,
            principal,
            artifacts,
            createProjectConfigStore(db).get,
            input,
          ),
        ],
      ]),
      undefined,
      { runId, action: "deliver-approved-work" },
    );
    await worker(signal);
    const result = recorded(authenticate().id);
    if (!result) throw new Error("The local Git delivery was not recorded");
    return result;
  } finally {
    machines.revoke(issued.credential.id, project);
  }
}
