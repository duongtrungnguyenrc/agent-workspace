import {
  invariantComplianceResults,
  requiredInvariantsPass,
} from "../application/invariants.ts";
import type { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import { hashJson } from "../application/content-hash.ts";
import {
  artifactInput,
  artifactRecord,
  evidenceRecord,
  evidenceInput,
  inspectEvidenceInput,
  localVerificationReport,
  localGitDelivery,
} from "../contracts/artifacts.ts";
import { contextBundle, id, revisionRef } from "../contracts/v0.ts";
import {
  artifactDigest,
  maxArtifactBytes,
} from "../filesystem/artifact-blobs.ts";
import { createLocalProjectAuthority } from "./local-project-authority.ts";
import {
  createMachineCredentials,
  machinePrincipal,
} from "./machine-credentials.ts";
import { createProjectConfigStore } from "./project-config.ts";
import { writeTransaction } from "./transaction.ts";
import { createWorkflowReadiness } from "./workflow-readiness.ts";
import { createInvariantWaivers } from "./invariant-waivers.ts";

type Principal = z.infer<typeof machinePrincipal>;
type Ref = z.infer<typeof revisionRef>;

export interface ArtifactBlobs {
  put(bytes: Uint8Array): string;
  read(hash: string): Uint8Array;
}

export function createArtifacts(
  db: DatabaseSync,
  blobs: ArtifactBlobs,
  clock = () => new Date(),
) {
  const authority = createLocalProjectAuthority(db);
  const credentials = createMachineCredentials(db);
  const configurations = createProjectConfigStore(db);
  const readiness = createWorkflowReadiness(db);
  const waivers = createInvariantWaivers(db);
  const checkpoint = db.prepare(`
    SELECT r.workflow_ref, r.config_revision, r.config_hash, r.current_step, r.work_item_ref, r.policy_ref,
           s.step_id, s.state, s.lease_id, s.lease_actor, s.lease_credential, s.lease_until
    FROM sdd_workflow_runs r JOIN sdd_workflow_steps s ON s.run_id = r.id
    WHERE r.project_id = ? AND r.id = ? AND s.ordinal = ?
  `);
  const context = db.prepare(`
    SELECT bundle FROM sdd_workflow_context_sessions
    WHERE run_id = ? AND ordinal <= ? ORDER BY ordinal DESC LIMIT 1
  `);
  const insertArtifact = db.prepare(`
    INSERT INTO sdd_artifacts (project_id, artifact_id, hash, size, run_id, step, producer, document)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const insertEvidence = db.prepare(`
    INSERT INTO sdd_evidence (project_id, evidence_id, artifact_id, producer, document)
    VALUES (?, ?, ?, ?, ?)
  `);
  const lookup = db.prepare(
    "SELECT document FROM sdd_artifacts WHERE project_id = ? AND artifact_id = ?",
  );
  const lookupEvidence = db.prepare(
    "SELECT document FROM sdd_evidence WHERE project_id = ? AND evidence_id = ?",
  );
  const verificationApproval = db.prepare(`
    SELECT executable_ref, session_id FROM sdd_workflow_effect_approvals
    WHERE run_id = ? AND ordinal < ? ORDER BY ordinal DESC LIMIT 1
  `);

  function matchesVerificationApproval(
    project: string,
    artifact: z.output<typeof artifactRecord>,
    configuration: Ref,
    expected: Ref,
  ) {
    const approval = verificationApproval.get(artifact.runId, artifact.step);
    const run = checkpoint.get(project, artifact.runId, artifact.step);
    if (
      !approval ||
      !run ||
      hashJson(artifact.source ?? null) !== hashJson(expected) ||
      hashJson(JSON.parse(String(approval.executable_ref))) !==
        hashJson(expected)
    )
      return false;
    return !!readiness.verification(
      {
        id: artifact.runId,
        projectId: project,
        ordinal: artifact.step,
        configuration,
        policy: revisionRef.parse(JSON.parse(String(run.policy_ref))),
        workItem: revisionRef.parse(JSON.parse(String(run.work_item_ref))),
      },
      String(approval.session_id),
      expected,
    );
  }

  function get(project: string, ref: Ref) {
    const row = lookup.get(project, ref.id);
    const record =
      row && artifactRecord.parse(JSON.parse(String(row.document)));
    if (
      !record ||
      record.ref.contentHash !== ref.contentHash ||
      record.ref.revision !== ref.revision
    ) {
      throw new Error("Artifact revision is unavailable in this project");
    }
    return record;
  }

  function verify(record: z.infer<typeof artifactRecord>) {
    const data = blobs.read(record.ref.contentHash);
    if (
      artifactDigest(data) !== record.ref.contentHash ||
      data.byteLength !== record.size
    ) {
      throw new Error("Artifact content hash or size does not match");
    }
    return data;
  }

  function authorizeWrite(actor: Principal, project: string) {
    const capability =
      actor.kind === "agent" ? "proposal.prepare" : "workflow.execute";
    if (!credentials.canAct(actor, project, capability))
      throw new Error("Artifact write is unauthorized");
  }

  function requireReader(actorId: string, project: string) {
    if (!authority.authorize(actorId, project, "project.read"))
      throw new Error("Artifact read is unauthorized");
  }

  function scopedArtifact(
    project: string,
    runId: string,
    step: number,
    ref: Ref,
  ) {
    const artifact = get(project, ref);
    if (artifact.runId !== runId || artifact.step > step)
      throw new Error("Artifact is unavailable for this workflow checkpoint");
    return artifact;
  }

  return {
    inspectRunArtifact(project: string, runId: string, step: number, ref: Ref) {
      const artifact = scopedArtifact(project, runId, step, ref);
      verify(artifact);
      const { leaseId: _lease, ...metadata } = artifact;
      return metadata;
    },
    inspectRunEvidence(
      project: string,
      runId: string,
      step: number,
      evidenceId: string,
    ) {
      const row = lookupEvidence.get(project, evidenceId);
      if (!row)
        throw new Error("Evidence is unavailable for this workflow checkpoint");
      const record = evidenceRecord.parse(JSON.parse(String(row.document)));
      const artifact = scopedArtifact(project, runId, step, record.artifact);
      const bytes = verify(artifact);
      const report =
        record.trust === "trusted_executor" &&
        record.method === "local-verification" &&
        localVerificationReport.parse(
          JSON.parse(Buffer.from(bytes).toString("utf8")),
        );
      if (
        report &&
        (report.evidenceId !== record.id ||
          report.executor !== record.producer ||
          report.runId !== artifact.runId ||
          report.step !== artifact.step ||
          report.result !== record.result ||
          hashJson(report.binding) !== hashJson(record.binding) ||
          hashJson(report.configuration) !== hashJson(record.configuration))
      )
        throw new Error("Verification report does not match its receipt");
      const session = context.get(runId, artifact.step);
      const bundle =
        session && contextBundle.parse(JSON.parse(String(session.bundle)));
      const { leaseId: _lease, ...metadata } = record;
      return {
        ...metadata,
        ...(report && {
          checks: report.checks.map((check) => ({
            ...check,
            findings: check.findings.slice(0, 10),
            findingCount: check.findings.length,
          })),
        }),
        ...(bundle?.invariantMatrix &&
          hashJson(bundle.ref) === hashJson(record.binding.contextBundle) && {
            compliance: invariantComplianceResults(
              bundle.invariantMatrix,
              record,
              waivers.active(project, runId, record, clock()),
            ),
          }),
      };
    },
    publish(
      principal: Principal,
      projectId: string,
      input: z.input<typeof artifactInput>,
      bytes: Uint8Array,
    ) {
      const actor = machinePrincipal.parse(principal);
      const project = id.parse(projectId);
      const request = artifactInput.parse(input);
      authorizeWrite(actor, project);
      if (!checkpoint.get(project, request.runId, request.step))
        throw new Error("Artifact run step is unavailable in this project");
      if (bytes.byteLength > maxArtifactBytes)
        throw new Error("Artifact exceeds the size limit");
      const hash = artifactDigest(bytes);
      if (blobs.put(bytes) !== hash)
        throw new Error("Artifact storage returned an invalid hash");
      return writeTransaction(db, () => {
        authorizeWrite(actor, project);
        const active = checkpoint.get(project, request.runId, request.step);
        const leaseId =
          active?.state === "running" &&
          active.lease_actor === actor.id &&
          active.lease_credential === actor.credentialId &&
          String(active.lease_until) > clock().toISOString()
            ? id.parse(active.lease_id)
            : undefined;
        const existing = lookup.get(project, request.id);
        const ref = { id: request.id, revision: 1, contentHash: hash };
        if (existing) {
          const known = artifactRecord.parse(
            JSON.parse(String(existing.document)),
          );
          const { createdAt: _created, ...original } = known;
          if (
            hashJson(original) !==
            hashJson({
              ...request,
              ref,
              size: bytes.byteLength,
              producer: actor.id,
              ...(leaseId && { leaseId }),
            })
          ) {
            throw new Error(
              "Artifact ID already refers to different content or provenance",
            );
          }
          return known;
        }
        const record = {
          ...request,
          ref,
          size: bytes.byteLength,
          producer: actor.id,
          ...(leaseId && { leaseId }),
          createdAt: new Date().toISOString(),
        };
        insertArtifact.run(
          project,
          request.id,
          hash,
          record.size,
          request.runId,
          request.step,
          actor.id,
          JSON.stringify(record),
        );
        return record;
      });
    },
    read(actorId: string, project: string, input: z.input<typeof revisionRef>) {
      requireReader(actorId, project);
      const artifact = get(project, revisionRef.parse(input));
      return { artifact, bytes: verify(artifact) };
    },
    recordEvidence(
      principal: Principal,
      projectId: string,
      input: z.input<typeof evidenceInput>,
    ) {
      const actor = machinePrincipal.parse(principal);
      const project = id.parse(projectId);
      const request = evidenceInput.parse(input);
      authorizeWrite(actor, project);
      if (
        request.trust === "trusted_executor" &&
        (actor.kind !== "runner" ||
          !credentials.canAct(actor, project, "evidence.verify"))
      ) {
        throw new Error("Trusted evidence requires a credentialed verifier");
      }
      const artifact = get(project, request.artifact);
      verify(artifact);
      return writeTransaction(db, () => {
        authorizeWrite(actor, project);
        const run = checkpoint.get(project, artifact.runId, artifact.step);
        if (!run) throw new Error("Evidence run step is unavailable");
        const configuration = revisionRef.parse({
          id: project,
          revision: run.config_revision,
          contentHash: run.config_hash,
        });
        const config = configurations.get(configuration);
        const workflow = revisionRef.parse(
          JSON.parse(String(run.workflow_ref)),
        );
        const definition = config?.workflows.find(
          ({ ref }) => hashJson(ref) === hashJson(workflow),
        )?.definition;
        const repositories = config?.manifest.repositories;
        const repo = repositories?.find(
          ({ id }) => id === request.binding.repository,
        );
        if (!repo) {
          throw new Error(
            "Evidence repository is not part of the pinned configuration",
          );
        }
        if (request.trust === "trusted_executor") {
          const managed = config?.manifest.technologyProfiles.find(
            ({ id }) => id === repo.technologyProfile,
          )?.verification;
          const executable = request.binding.executable;
          if (
            (managed && !executable) ||
            (executable &&
              !matchesVerificationApproval(
                project,
                artifact,
                configuration,
                executable,
              ))
          )
            throw new Error(
              "Trusted report must pin the current approved ExecutableTicket",
            );
        }
        const session = context.get(artifact.runId, artifact.step);
        const bundle =
          session && contextBundle.parse(JSON.parse(String(session.bundle)));
        if (
          !bundle ||
          hashJson(bundle.ref) !== hashJson(request.binding.contextBundle)
        ) {
          throw new Error("Evidence must pin the run Context Bundle");
        }
        if (
          request.trust === "trusted_executor" &&
          (!request.binding.baseCommit ||
            artifact.kind !== "test_report" ||
            definition?.steps.find(({ id }) => id === run.step_id)?.action !==
              "verify-workspace" ||
            artifact.producer !== actor.id ||
            !artifact.leaseId ||
            artifact.leaseId !== run.lease_id ||
            run.current_step !== artifact.step ||
            run.state !== "running" ||
            run.lease_actor !== actor.id ||
            run.lease_credential !== actor.credentialId ||
            String(run.lease_until) <= clock().toISOString() ||
            !credentials.canAct(actor, project, "evidence.verify"))
        ) {
          throw new Error(
            "Trusted evidence requires the active verifier's report and lease",
          );
        }
        const record = evidenceRecord.parse({
          ...request,
          producer: actor.id,
          ...(request.trust === "trusted_executor" && {
            leaseId: artifact.leaseId,
          }),
          workflow,
          configuration: {
            id: project,
            revision: run.config_revision,
            contentHash: run.config_hash,
          },
          observedAt: clock().toISOString(),
        });
        insertEvidence.run(
          project,
          record.id,
          artifact.id,
          actor.id,
          JSON.stringify(record),
        );
        return record;
      });
    },
    verificationResult(
      project: string,
      runId: string,
      step: number,
      evidenceId: string,
      actor: Principal,
      leaseId: string,
    ) {
      const row = lookupEvidence.get(project, evidenceId);
      if (!row || !credentials.canAct(actor, project, "evidence.verify")) {
        throw new Error(
          "A trusted receipt for the active verification lease is required",
        );
      }
      const record = evidenceRecord.parse(JSON.parse(String(row.document)));
      const artifact = get(project, record.artifact);
      if (
        record.trust !== "trusted_executor" ||
        record.leaseId !== leaseId ||
        record.producer !== actor.id ||
        artifact.runId !== runId ||
        artifact.step !== step
      ) {
        throw new Error(
          "A trusted receipt for the active verification lease is required",
        );
      }
      verify(artifact);
      const session = context.get(runId, step);
      const bundle =
        session && contextBundle.parse(JSON.parse(String(session.bundle)));
      if (
        !bundle ||
        hashJson(bundle.ref) !== hashJson(record.binding.contextBundle) ||
        (record.binding.executable &&
          !matchesVerificationApproval(
            project,
            artifact,
            record.configuration,
            record.binding.executable,
          ))
      )
        return "failed";
      if (
        record.result === "passed" &&
        !requiredInvariantsPass(
          bundle.invariantMatrix,
          record,
          waivers.active(project, runId, record, clock()),
        )
      )
        return "failed";
      return record.result;
    },
    deliveryProof(
      project: string,
      runId: string,
      evidenceId: string,
      bundle: Ref,
    ) {
      const row = lookupEvidence.get(project, evidenceId);
      if (!row) return undefined;
      const record = evidenceRecord.parse(JSON.parse(String(row.document)));
      if (
        record.trust !== "trusted_executor" ||
        record.result !== "passed" ||
        !record.leaseId ||
        hashJson(record.binding.contextBundle) !== hashJson(bundle)
      )
        return undefined;
      try {
        const artifact = get(project, record.artifact);
        if (artifact.runId !== runId) return undefined;
        const session = context.get(runId, artifact.step);
        const pinned =
          session && contextBundle.parse(JSON.parse(String(session.bundle)));
        if (
          !pinned ||
          hashJson(pinned.ref) !== hashJson(bundle) ||
          !requiredInvariantsPass(
            pinned.invariantMatrix,
            record,
            waivers.active(project, runId, record, clock()),
          )
        )
          return undefined;
        verify(artifact);
        return record.binding;
      } catch {
        return undefined;
      }
    },
    deliveryResult(
      project: string,
      runId: string,
      step: number,
      actor: Principal,
      leaseId: string,
      ref: Ref,
      expected: {
        verificationEvidence: string;
        binding: z.output<typeof evidenceInput>["binding"];
        configuration: Ref;
        workItem: Ref;
        executable: Ref;
      },
    ) {
      const artifact = get(project, ref);
      const report = localGitDelivery.parse(
        JSON.parse(Buffer.from(verify(artifact)).toString("utf8")),
      );
      if (
        artifact.kind !== "git_delivery" ||
        artifact.runId !== runId ||
        artifact.step !== step ||
        artifact.leaseId !== leaseId ||
        artifact.producer !== actor.id ||
        actor.kind !== "runner" ||
        !credentials.canAct(actor, project, "evidence.verify") ||
        hashJson(artifact.source ?? null) !== hashJson(expected.executable) ||
        report.runId !== runId ||
        report.verificationEvidence !== expected.verificationEvidence ||
        hashJson(report.binding) !== hashJson(expected.binding) ||
        hashJson(report.configuration) !== hashJson(expected.configuration) ||
        hashJson(report.workItem) !== hashJson(expected.workItem)
      )
        throw new Error(
          "Git delivery artifact does not match the approved checkpoint",
        );
      return { artifact: artifact.ref, delivery: report };
    },
    verifyEvidence(
      actorId: string,
      project: string,
      expected: z.input<typeof inspectEvidenceInput>,
    ) {
      requireReader(actorId, project);
      const request = inspectEvidenceInput.parse(expected);
      const row = lookupEvidence.get(project, request.id);
      if (!row) throw new Error("Evidence is unavailable in this project");
      const record = evidenceRecord.parse(JSON.parse(String(row.document)));
      if (
        hashJson(record.binding) !== hashJson(request.binding) ||
        hashJson(record.workflow) !== hashJson(request.workflow) ||
        hashJson(record.configuration) !== hashJson(request.configuration)
      ) {
        throw new Error(
          "Evidence does not match the requested repository, commit, diff, context, environment, or revisions",
        );
      }
      verify(get(project, record.artifact));
      return record;
    },
  };
}
