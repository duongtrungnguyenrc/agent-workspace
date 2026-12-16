import { createContextDiscovery } from "./context-discovery.ts";
import type { DatabaseSync } from "node:sqlite";
import {
  runNextWorkflowStep,
  type WorkflowExecutor,
} from "../application/workflow-worker.ts";
import { hashJson } from "../application/content-hash.ts";
import {
  inspectGitWorktree,
  readExecutionHead,
  verifyGitDelivery,
} from "../filesystem/git-delivery.ts";
import type { createArtifacts } from "./artifacts.ts";
import type { machinePrincipal } from "./machine-credentials.ts";
import type { z } from "zod";
import { createProjectConfigStore } from "./project-config.ts";
import { createWorkflowRuns } from "./workflow-runs.ts";
import { createGitWorktreeStore } from "./git-worktrees.ts";
import {
  localVerificationExecutor,
  type LocalVerification,
} from "./local-verification.ts";

export function createLocalWorkflowWorker(
  db: DatabaseSync,
  workspace: string,
  projectId: string,
  principal: z.infer<typeof machinePrincipal>,
  artifacts: ReturnType<typeof createArtifacts>,
  executors: ReadonlyMap<string, WorkflowExecutor>,
  verification?: LocalVerification,
  only?: { runId: string; action: string },
) {
  const workflow = createWorkflowRuns(
    db,
    undefined,
    artifacts,
    (path, prepared) => readExecutionHead(workspace, path, prepared),
  );
  const configurations = createProjectConfigStore(db);
  const discovery = createContextDiscovery(db);
  const gitWorktrees = createGitWorktreeStore(db);
  const registered = new Map(executors);
  if (verification) {
    registered.set(
      "verify-workspace",
      localVerificationExecutor(
        workspace,
        projectId,
        principal,
        workflow,
        artifacts,
        configurations.get,
        verification,
        (runId, repository) => gitWorktrees.get(projectId, runId, repository),
      ),
    );
  }
  registered.set("discover-context", {
    mode: "automatic",
    execute({ run }) {
      if (!run.workItem)
        throw new Error("Discovery requires a Work Item revision");
      return {
        kind: "success",
        discovery: discovery.compile(
          projectId,
          run.workItem,
          run.configuration,
        ),
      };
    },
  });
  return (signal?: AbortSignal) =>
    runNextWorkflowStep(
      {
        claim: () =>
          workflow.claim(
            principal,
            projectId,
            only ??
              (verification && {
                runId: verification.runId,
                action: "verify-workspace",
              }),
          ),
        authorizeEffect(work, capability) {
          const { gitWorktrees: prepared, ...authorization } =
            workflow.authorizeEffect(
              principal,
              work.run.id,
              work.leaseId,
              capability,
            );
          if (!prepared?.length) return authorization;
          const config = configurations.get(work.run.configuration);
          return {
            ...authorization,
            worktrees: prepared.map((plan) => {
              const repo = config?.manifest.repositories.find(
                ({ id }) => id === plan.repository,
              );
              if (!repo)
                throw new Error("Prepared worktree repository is unavailable");
              return {
                repository: plan.repository,
                path: inspectGitWorktree(workspace, repo.path, plan).path,
                branch: plan.branch,
                baseCommit: plan.baseCommit,
              };
            }),
          };
        },
        verifyDelivery(work, binding) {
          const config = configurations.get(work.run.configuration);
          if (
            !config ||
            config.ref.id !== projectId ||
            hashJson(config.ref) !== hashJson(work.run.configuration)
          ) {
            throw new Error("Pinned project configuration is unavailable");
          }
          const repository = config.manifest.repositories.find(
            ({ id }) => id === binding.repository,
          );
          if (!repository)
            throw new Error(
              "Receipt repository is unavailable in the pinned configuration",
            );
          const prepared = gitWorktrees.get(
            projectId,
            work.run.id,
            repository.id,
          );
          if (
            prepared &&
            (binding.baseCommit !== prepared.baseCommit ||
              hashJson(binding.contextBundle) !== hashJson(prepared.context) ||
              hashJson(binding.executable ?? null) !==
                hashJson(prepared.executable))
          )
            throw new Error(
              "Delivery evidence does not match the approved Git worktree",
            );
          const checkout =
            prepared &&
            inspectGitWorktree(workspace, repository.path, prepared);
          verifyGitDelivery(
            checkout ? checkout.path : workspace,
            checkout ? "." : repository.path,
            binding,
            (changedPaths) => {
              const capability = work.effect?.capability;
              if (!capability)
                throw new Error("Delivery requires a managed capability");
              workflow.authorizeEffect(
                principal,
                work.run.id,
                work.leaseId,
                capability,
                { changedPaths },
              );
            },
          );
        },
        complete: (command) => workflow.complete(principal, command),
      },
      registered,
      { signal },
    );
}
