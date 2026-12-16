import { randomUUID } from "node:crypto";
import type { z } from "zod";
import type { verificationBinding } from "../contracts/artifacts.ts";
import type { revisionRef } from "../contracts/v0.ts";
import type { workflowCompletion } from "../contracts/workflow-runtime.ts";
import type { Outputs } from "./workflow-runtime.ts";

type Completion = z.input<typeof workflowCompletion>;
type EffectAuthorization = {
  capability: string;
  idempotencyKey: string;
  sessionId: string;
  bundle: z.infer<typeof revisionRef>;
  executable: z.infer<typeof revisionRef>;
  verificationEvidence?: string;
  verificationBinding?: z.infer<typeof verificationBinding>;
  worktrees?: ReadonlyArray<{
    repository: string;
    path: string;
    branch: string;
    baseCommit: string;
  }>;
};

type LeasedWork = {
  run: {
    id: string;
    ordinal: number;
    configuration: z.infer<typeof revisionRef>;
    workItem?: z.infer<typeof revisionRef>;
  };
  leaseId: string;
  leaseUntil: string;
  action: string;
  inputs: Outputs;
  consumed: Outputs;
  effect?: EffectAuthorization;
};

export type WorkflowExecutor = {
  mode: "automatic" | "effect";
  execute(
    input: Readonly<LeasedWork>,
    signal: AbortSignal,
  ):
    | Extract<Completion["result"], { kind: "success" }>
    | Promise<Extract<Completion["result"], { kind: "success" }>>;
};

// Trusted local adapters bind these operations to an authenticated runner in
// a single project. No database transaction spans the executor callback.
export async function runNextWorkflowStep<T>(
  operations: {
    claim(): LeasedWork | undefined;
    authorizeEffect(work: LeasedWork, capability: string): EffectAuthorization;
    verifyDelivery?(
      work: LeasedWork,
      binding: z.infer<typeof verificationBinding>,
    ): void;
    complete(command: Completion): T;
  },
  executors: ReadonlyMap<string, WorkflowExecutor>,
  options: { signal?: AbortSignal; now?: () => number } = {},
) {
  if (options.signal?.aborted) return undefined;
  const work = operations.claim();
  if (!work) return undefined;
  const now = options.now ?? Date.now;
  const leaseExpiry = Date.parse(work.leaseUntil);
  const remaining = leaseExpiry - now();
  if (remaining <= 0) return undefined;
  const command = {
    runId: work.run.id,
    leaseId: work.leaseId,
    requestId: randomUUID(),
  };
  const executor = executors.get(work.action);
  if (!executor || executor.mode !== (work.effect ? "effect" : "automatic")) {
    return operations.complete({
      ...command,
      result: { kind: "failure", code: "executor_unavailable" },
    });
  }
  let effect: EffectAuthorization | undefined;
  try {
    effect =
      work.effect && operations.authorizeEffect(work, work.effect.capability);
    if (effect?.verificationEvidence) {
      if (!effect.verificationBinding || !operations.verifyDelivery) {
        throw new Error("Delivery verifier is unavailable");
      }
      operations.verifyDelivery(work, effect.verificationBinding);
      const current = operations.authorizeEffect(work, effect.capability);
      if (current.verificationEvidence !== effect.verificationEvidence) {
        throw new Error("The delivery verification receipt changed");
      }
      effect = current;
    }
  } catch {
    return operations.complete({
      ...command,
      result: { kind: "failure", code: "effect_authorization_failed" },
    });
  }
  const dispatchTime = leaseExpiry - now();
  if (dispatchTime <= 0) return undefined;
  const deadline = AbortSignal.timeout(dispatchTime);
  const signal = options.signal
    ? AbortSignal.any([options.signal, deadline])
    : deadline;
  if (signal.aborted) return undefined;

  let abort: (() => void) | undefined;
  let result: Completion["result"] | undefined;
  try {
    const interrupted = new Promise<undefined>((resolve) => {
      abort = () => resolve(undefined);
      signal.addEventListener("abort", abort, { once: true });
    });
    result = await Promise.race([
      interrupted,
      Promise.resolve().then(() =>
        signal.aborted
          ? undefined
          : executor.execute({ ...work, effect }, signal),
      ),
    ]);
  } catch {
    result = { kind: "failure", code: "executor_failed" };
  } finally {
    if (abort) signal.removeEventListener("abort", abort);
  }
  if (signal.aborted || !result) return undefined;
  return operations.complete({ ...command, result });
}
