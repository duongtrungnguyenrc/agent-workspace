import { randomUUID } from "node:crypto";
import type { ProjectConfigBundle } from "../contracts/project-config.ts";
import { localVerificationReport } from "../contracts/artifacts.ts";
import type { WorkflowExecutor } from "../application/workflow-worker.ts";
import { hashJson } from "../application/content-hash.ts";
import { inspectCommitCandidate, inspectGitWorktree, readGitDeliveryState } from "../filesystem/git-delivery.ts";
import type { GitWorktree } from "../contracts/git-worktree.ts";
import type { GitCommitCandidate } from "../contracts/git-commit.ts";
import { executeVerificationChecks } from "../filesystem/verification-executor.ts";
import { executeTddCycle } from "../filesystem/tdd-execution.ts";
import { resolve } from "node:path";
import type { createArtifacts } from "./artifacts.ts";
import type { createWorkflowRuns } from "./workflow-runs.ts";
import type { machinePrincipal } from "./machine-credentials.ts";
import type { z } from "zod";

export type LocalVerification = Readonly<{
  runId: string;
  repository: string;
  baseCommit: string;
  programs: ReadonlyMap<string, string>;
  tddSnapshots?: Record<string, { red: string; green: string; baseCommit: string }>;
}>;

export function localVerificationExecutor(
  workspace: string,
  project: string,
  principal: z.output<typeof machinePrincipal>,
  workflow: ReturnType<typeof createWorkflowRuns>,
  artifacts: ReturnType<typeof createArtifacts>,
  getConfig: (ref: ProjectConfigBundle["ref"]) => ProjectConfigBundle | undefined,
  options: LocalVerification,
  worktree: (runId: string, repository: string) => GitWorktree | undefined,
  candidateFor: (runId: string, repository: string) => GitCommitCandidate | undefined,
): WorkflowExecutor {
  return {
    mode: "automatic",
    async execute(work, signal) {
      const config = getConfig(work.run.configuration);
      const repo = config?.manifest.repositories.find(({ id }) => id === options.repository);
      const checks = config?.manifest.technologyProfiles.find(({ id }) => id === repo?.technologyProfile)?.verification;
      if (
        work.run.id !== options.runId ||
        config?.ref.id !== project ||
        !repo ||
        !checks ||
        config.manifest.repositories.length !== 1
      )
        throw new Error("Verification requires a configured single-repository profile");
      const { context, executable } = workflow.verificationContext(principal, work.run.id, work.leaseId);
      const prepared = worktree(work.run.id, repo.id);
      if (
        prepared &&
        (options.baseCommit !== prepared.baseCommit ||
          hashJson(context.ref) !== hashJson(prepared.context) ||
          hashJson(executable) !== hashJson(prepared.executable))
      )
        throw new Error("Verification inputs do not match the approved Git worktree");
      const candidate = candidateFor(work.run.id, repo.id);
      if (candidate && (!prepared || hashJson(candidate.worktree) !== hashJson(prepared)))
        throw new Error("The candidate does not match the approved Git worktree");
      const repositoryPath = repo.path;
      function checkoutForVerification() {
        return candidate
          ? inspectCommitCandidate(workspace, repositoryPath, candidate)
          : prepared && inspectGitWorktree(workspace, repositoryPath, prepared);
      }
      const checkout = checkoutForVerification();
      const root = checkout ? checkout.path : workspace;
      const path = checkout ? "." : repo.path;
      let changedPaths: readonly string[] = [];
      const initial = readGitDeliveryState(root, path, options.baseCommit, (paths) => {
        changedPaths = paths;
      });
      const results = await executeVerificationChecks(root, path, checks, changedPaths, options.programs, signal);
      const tddCycles = [];
      for (const check of checks) {
        if (check.kind !== "command" || !check.tdd) continue;
        const result = results.find(({ id }) => id === check.id)!;
        if (result.outcome !== "passed") continue;
        const snapshots = options.tddSnapshots?.[check.id];
        const program = options.programs.get(check.program);
        if (!snapshots || !program) {
          result.outcome = "inconclusive";
          result.diagnostic = "missing_tdd_snapshots";
          continue;
        }
        try {
          const finalRoot = resolve(root, path);
          readGitDeliveryState(snapshots.red, ".", options.baseCommit);
          const cycle = await executeTddCycle(
            finalRoot,
            {
              ...check.tdd,
              ...snapshots,
              executable: program,
              args: check.args,
              cwd: check.cwd,
              timeoutMs: check.timeoutMs,
            },
            signal,
          );
          if (cycle.snapshots[2].commit !== initial.commit) {
            throw new Error("TDD verified a different delivery commit");
          }
          tddCycles.push({ check: check.id, ...cycle });
        } catch {
          signal.throwIfAborted();
          result.outcome = "inconclusive";
          result.diagnostic = "tdd_execution_failed";
        }
      }
      signal.throwIfAborted();
      checkoutForVerification();
      const observed = readGitDeliveryState(root, path, options.baseCommit);
      const current = workflow.verificationContext(principal, work.run.id, work.leaseId);
      if (
        hashJson(initial) !== hashJson(observed) ||
        hashJson(current.context.ref) !== hashJson(context.ref) ||
        hashJson(current.executable) !== hashJson(executable)
      )
        throw new Error("Verification inputs changed while running checks");
      const blocking = results.filter(({ enforcement }) => enforcement === "block");
      const result = blocking.some(({ outcome }) => outcome === "failed")
        ? "failed"
        : blocking.some(({ outcome }) => outcome === "inconclusive") ||
            results.every(({ outcome }) => outcome === "skipped" || outcome === "inconclusive")
          ? "inconclusive"
          : "passed";
      const invariantChecks = (context.invariantMatrix ?? []).flatMap((entry) => {
        const check = results.find(({ id }) => id === entry.verificationMethod);
        if (entry.applicability !== "applicable" || !check || check.outcome === "skipped") return [];
        return [
          {
            invariant: entry.invariant,
            method: check.id,
            result: check.outcome,
          },
        ];
      });
      const binding = {
        ...initial,
        repository: repo.id,
        contextBundle: context.ref,
        executable,
        environment: "local",
      };
      const findingsByCheck = results.map((check) => {
        const spec = checks.find(({ id }) => id === check.id)!;
        const invariantIds = new Set(
          invariantChecks.filter(({ method }) => method === spec.id).map(({ invariant }) => invariant.id),
        );
        const ruleIds = new Set(
          config.manifest.invariants.filter(({ id }) => invariantIds.has(id)).flatMap(({ rules }) => rules),
        );
        return {
          ...check,
          verification: {
            id: spec.id,
            revision: config.ref.revision,
            contentHash: hashJson(spec),
          },
          rules: config.manifest.rules
            .filter(({ id }) => ruleIds.has(id))
            .map((rule) => ({
              id: rule.id,
              revision: config.ref.revision,
              contentHash: hashJson(rule),
            })),
        };
      });
      const verificationEvidence = randomUUID();
      const artifact = artifacts.publish(
        principal,
        project,
        {
          id: randomUUID(),
          kind: "test_report",
          mediaType: "application/json",
          runId: work.run.id,
          step: work.run.ordinal,
          source: executable,
        },
        Buffer.from(
          JSON.stringify(
            localVerificationReport.parse({
              schemaVersion: 0,
              evidenceId: verificationEvidence,
              executor: principal.id,
              runId: work.run.id,
              step: work.run.ordinal,
              configuration: config.ref,
              binding,
              result,
              checks: findingsByCheck,
              invariantChecks,
              ...(tddCycles.length && { tddCycles }),
            }),
          ),
        ),
      );
      artifacts.recordEvidence(principal, project, {
        id: verificationEvidence,
        artifact: artifact.ref,
        method: "local-verification",
        trust: "trusted_executor",
        binding,
        result,
        invariantChecks,
      });
      return { kind: "success", verificationEvidence };
    },
  };
}
