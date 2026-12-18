import type { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import { redactSensitiveValue } from "../../server/security/redaction.ts";
import { hashJson } from "../application/content-hash.ts";
import { invariantWaiverInput } from "../contracts/invariant-waivers.ts";
import { id } from "../contracts/v0.ts";
import { inspectCommitCandidate, inspectGitWorktree, readGitDeliveryState } from "../filesystem/git-delivery.ts";
import { createGitWorktreeStore } from "../persistence/git-worktrees.ts";
import { createGitCommitStore } from "../persistence/git-commits.ts";
import { createInvariantWaivers } from "../persistence/invariant-waivers.ts";
import { createLocalHumanCredentials } from "../persistence/local-human-credentials.ts";
import { createLocalProjectAuthority } from "../persistence/local-project-authority.ts";
import { createProjectConfigStore } from "../persistence/project-config.ts";
import { writeTransaction, readTransaction } from "../persistence/transaction.ts";
import { createWorkflowRuns } from "../persistence/workflow-runs.ts";

export function localInvariantWaivers(db: DatabaseSync, session: { projectId: string; token: string }) {
  const humans = createLocalHumanCredentials(db);
  const authority = createLocalProjectAuthority(db);
  const workflow = createWorkflowRuns(db);
  const configurations = createProjectConfigStore(db);
  const waivers = createInvariantWaivers(db);
  const worktrees = createGitWorktreeStore(db);
  const commits = createGitCommitStore(db);
  const project = id.parse(session.projectId);

  function authenticate() {
    const actor = humans.authenticate(session.token);
    if (!actor || actor.projectId !== project) throw new Error("A current project session is required");
    return actor;
  }

  return {
    grant(workspace: string, run: unknown, input: unknown) {
      const runId = id.parse(run);
      const request = invariantWaiverInput.parse(input);
      const rationale = String(redactSensitiveValue(request.rationale));
      const expiresAt = new Date(request.expiresAt).toISOString();
      function prepare() {
        const actor = authenticate();
        if (!authority.authorize(actor.id, project, "invariant.waive"))
          throw new Error("Invariant waiver requires project administrator permission");
        const prior = waivers.find(project, runId, request.requestId);
        if (prior) {
          if (
            prior.approver !== actor.id ||
            prior.rationale !== rationale ||
            prior.expiresAt !== expiresAt ||
            prior.binding.baseCommit !== request.baseCommit ||
            prior.binding.repository !== request.repository ||
            hashJson(prior.invariant) !== hashJson(request.invariant)
          )
            throw new Error("Waiver request already refers to a different decision");
          return { prior };
        }
        const target = workflow.waiverTarget(actor.id, project, runId);
        const config = configurations.get(target.run.configuration);
        const invariant = config?.manifest.invariants.find(({ id }) => id === request.invariant.id);
        const entry = target.context.invariantMatrix?.find(
          ({ invariant }) => hashJson(invariant) === hashJson(request.invariant),
        );
        const repo = config?.manifest.repositories.find(({ id }) => id === request.repository);
        if (
          !entry ||
          entry.applicability !== "applicable" ||
          !repo ||
          !invariant?.waiverMaxHours ||
          (invariant.scope?.repositories && !invariant.scope.repositories.includes(repo.id)) ||
          (invariant.scope?.technologyProfiles && !invariant.scope.technologyProfiles.includes(repo.technologyProfile))
        )
          throw new Error("The exact applicable invariant and repository must permit a waiver");
        const now = new Date();
        const duration = Date.parse(expiresAt) - now.getTime();
        if (duration <= 0 || duration > invariant.waiverMaxHours * 3_600_000)
          throw new Error("Waiver expiry must be within the configured maximum");
        const prepared = worktrees.get(project, runId, repo.id);
        if (
          prepared &&
          (prepared.baseCommit !== request.baseCommit ||
            hashJson(prepared.context) !== hashJson(target.context.ref) ||
            hashJson(prepared.executable) !== hashJson(target.executable))
        )
          throw new Error("The waiver inputs do not match the approved Git worktree");
        const candidate = commits.get(project, runId, repo.id);
        if (candidate && (!prepared || hashJson(prepared) !== hashJson(candidate.worktree)))
          throw new Error("The commit candidate does not match the approved Git worktree");
        const checkout = candidate
          ? inspectCommitCandidate(workspace, repo.path, candidate)
          : prepared && inspectGitWorktree(workspace, repo.path, prepared);
        return { actor: actor.id, repo, target, now, checkout };
      }
      const reviewed = readTransaction(db, prepare);
      if (reviewed.prior) return reviewed.prior;
      const implementation = readGitDeliveryState(
        reviewed.checkout ? reviewed.checkout.path : workspace,
        reviewed.checkout ? "." : reviewed.repo.path,
        request.baseCommit,
      );
      return writeTransaction(db, () => {
        const current = prepare();
        if (current.prior) return current.prior;
        if (
          current.actor !== reviewed.actor ||
          current.target.run.version !== reviewed.target.run.version ||
          hashJson(current.target.context.ref) !== hashJson(reviewed.target.context.ref) ||
          hashJson(current.target.executable) !== hashJson(reviewed.target.executable) ||
          hashJson(current.checkout ?? null) !== hashJson(reviewed.checkout ?? null)
        )
          throw new Error("The verification checkpoint changed while approving the waiver");
        return waivers.record(
          request.requestId,
          {
            projectId: project,
            runId,
            approver: current.actor,
            invariant: request.invariant,
            configuration: current.target.run.configuration,
            rationale,
            expiresAt,
            binding: {
              ...implementation,
              repository: current.repo.id,
              contextBundle: current.target.context.ref,
              executable: current.target.executable,
              environment: "local",
            },
          },
          current.now,
        );
      });
    },
    history(run: unknown, offset: unknown = 0) {
      const actor = authenticate();
      const runId = id.parse(run);
      workflow.inspect(actor.id, runId, 0, project);
      return waivers.history(project, runId, z.int().nonnegative().max(10_000).parse(offset));
    },
  };
}
