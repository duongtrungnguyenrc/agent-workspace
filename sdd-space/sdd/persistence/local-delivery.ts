import { randomUUID } from "node:crypto";
import type { z } from "zod";
import { redactSensitiveValue } from "../../server/security/redaction.ts";
import type { WorkflowExecutor } from "../application/workflow-worker.ts";
import { localGitDelivery, type localDeliveryInput } from "../contracts/artifacts.ts";
import type { ProjectConfigBundle } from "../contracts/project-config.ts";
import { readGitBranch, verifyGitDelivery } from "../filesystem/git-delivery.ts";
import type { createArtifacts } from "./artifacts.ts";
import type { machinePrincipal } from "./machine-credentials.ts";

export function localDeliveryExecutor(
  workspace: string,
  principal: z.output<typeof machinePrincipal>,
  artifacts: ReturnType<typeof createArtifacts>,
  getConfig: (ref: ProjectConfigBundle["ref"]) => ProjectConfigBundle | undefined,
  input: z.output<typeof localDeliveryInput>,
): WorkflowExecutor {
  return {
    mode: "effect",
    execute(work, signal) {
      const config = getConfig(work.run.configuration);
      const repository = config?.manifest.repositories.find(({ id }) => id === input.repository);
      const effect = work.effect;
      const binding = effect?.verificationBinding;
      if (
        !config ||
        !repository ||
        !effect ||
        !binding ||
        !work.run.workItem ||
        binding.commit !== input.commit ||
        binding.repository !== input.repository ||
        effect.verificationEvidence !== input.verificationEvidence
      )
        throw new Error("Delivery does not match the requested verification receipt");
      const prepared = effect.worktrees?.find((plan) => plan.repository === repository.id);
      const root = prepared ? prepared.path : workspace;
      const path = prepared ? "." : repository.path;
      const branch = readGitBranch(root, path);
      let paths: readonly string[] = [];
      verifyGitDelivery(root, path, binding, (changed) => {
        paths = changed;
      });
      if (
        (prepared && branch !== prepared.branch) ||
        readGitBranch(root, path) !== branch ||
        (branch && redactSensitiveValue(branch) !== branch) ||
        paths.some((changed) => redactSensitiveValue(changed) !== changed)
      )
        throw new Error("The delivery branch or changed paths cannot be recorded");
      signal.throwIfAborted();
      const delivery = localGitDelivery.parse({
        schemaVersion: 0,
        runId: work.run.id,
        workItem: work.run.workItem,
        configuration: config.ref,
        verificationEvidence: input.verificationEvidence,
        binding,
        branch,
        paths: [...paths].sort(),
        ...(input.implementations.length && {
          implementations: input.implementations,
        }),
      });
      const artifact = artifacts.publish(
        principal,
        config.ref.id,
        {
          id: randomUUID(),
          kind: "git_delivery",
          mediaType: "application/json",
          runId: work.run.id,
          step: work.run.ordinal,
          source: effect.executable,
        },
        Buffer.from(JSON.stringify(delivery)),
      );
      return { kind: "success", deliveryArtifact: artifact.ref };
    },
  };
}
