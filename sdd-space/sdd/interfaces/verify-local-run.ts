import type { DatabaseSync } from "node:sqlite";
import { dirname, join } from "node:path";
import { z } from "zod";
import { recordAudit } from "../../server/security/audit.ts";
import { id } from "../contracts/v0.ts";
import { createArtifactBlobs } from "../filesystem/artifact-blobs.ts";
import { createArtifacts } from "../persistence/artifacts.ts";
import { createLocalHumanCredentials } from "../persistence/local-human-credentials.ts";
import { createLocalProjectAuthority } from "../persistence/local-project-authority.ts";
import { createLocalWorkflowWorker } from "../persistence/local-workflow-worker.ts";
import { createMachineCredentials } from "../persistence/machine-credentials.ts";
import { writeTransaction } from "../persistence/transaction.ts";

const localOptions = z.strictObject({
  repository: id,
  baseCommit: z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/),
  programs: z.record(id.max(100), z.string().min(1).max(4096)).refine((programs) => Object.keys(programs).length <= 16),
  tddSnapshots: z
    .record(
      id,
      z.strictObject({
        red: z.string().min(1).max(4096),
        green: z.string().min(1).max(4096),
        baseCommit: z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/),
      }),
    )
    .optional(),
});

export async function verifyLocalRun(
  db: DatabaseSync,
  workspace: string,
  session: { projectId: string; token: string },
  run: unknown,
  options: unknown,
  signal?: AbortSignal,
) {
  const runId = id.parse(run);
  const input = localOptions.parse(options);
  const location = db.location();
  if (!location) throw new Error("Local verification requires a persistent workspace");
  const humans = createLocalHumanCredentials(db);
  const authority = createLocalProjectAuthority(db);
  const machines = createMachineCredentials(db);
  const actorId = `${session.projectId}:local-verifier`;
  const credential = writeTransaction(db, () => {
    const actor = humans.authenticate(session.token);
    if (
      !actor ||
      actor.projectId !== session.projectId ||
      !authority.authorize(actor.id, session.projectId, "policy.configure")
    )
      throw new Error("Local verification requires a current project administrator session");
    const existing = db.prepare("SELECT kind FROM sdd_local_actors WHERE id = ?").get(actorId);
    if (!existing) authority.createActor({ id: actorId, kind: "runner" });
    else if (existing.kind !== "runner") throw new Error("Local verifier identity is unavailable");
    const issued = machines.issue({
      actorId,
      projectId: session.projectId,
      actions: ["workflow.execute", "evidence.verify"],
      expiresAt: new Date(Date.now() + 10 * 60_000).toISOString(),
    });
    recordAudit(db, {
      action: "sdd.verifier.session",
      status: "succeeded",
      actor: actor.id,
      detail: { projectId: session.projectId, runId, runnerId: actorId },
    });
    return issued;
  });
  try {
    const artifacts = createArtifacts(db, createArtifactBlobs(join(dirname(location), "sdd-artifacts")));
    const worker = createLocalWorkflowWorker(
      db,
      workspace,
      session.projectId,
      { id: actorId, kind: "runner", credentialId: credential.id },
      artifacts,
      new Map(),
      { ...input, runId, programs: new Map(Object.entries(input.programs)) },
    );
    return await worker(signal);
  } finally {
    machines.revoke(credential.id, session.projectId);
  }
}
