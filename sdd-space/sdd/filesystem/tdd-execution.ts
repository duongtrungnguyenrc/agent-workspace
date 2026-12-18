import { createHash } from "node:crypto";
import { lstatSync, readFileSync, realpathSync } from "node:fs";
import { isAbsolute, resolve } from "node:path";
import { z } from "zod";
import { hashJson } from "../application/content-hash.ts";
import { id } from "../contracts/v0.ts";
import { repositoryPath, testAssertionId, testCaseId, verificationCheck } from "../contracts/verification.ts";
import { executedTddCycle } from "../contracts/tdd-cycle.ts";
import { readGitDeliveryState } from "./git-delivery.ts";
import { executeVerificationChecks } from "./verification-executor.ts";

const executionInput = z.strictObject({
  criterionId: id,
  testId: testCaseId,
  expectedRedAssertion: testAssertionId.optional(),
  baseCommit: z.string().regex(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/),
  red: z.string().max(4096).refine(isAbsolute),
  green: z.string().max(4096).refine(isAbsolute),
  testFiles: z
    .array(repositoryPath.refine((path) => path !== "."))
    .min(1)
    .max(100),
  executable: z.string().refine(isAbsolute),
  args: z.array(z.string()).max(40),
  timeoutMs: z.int().min(10).max(120_000).default(30_000),
  cwd: repositoryPath.default("."),
});

function fingerprint(root: string, files: string[]) {
  return hashJson(
    files.map((file) => {
      const path = resolve(root, file);
      if (realpathSync(path) !== path || !lstatSync(path).isFile()) {
        throw new Error("Test inputs must be regular repository files");
      }
      return { file, hash: createHash("sha256").update(readFileSync(path)).digest("hex") };
    }),
  );
}

export async function executeTddCycle(root: string, input: unknown, signal: AbortSignal) {
  const plan = executionInput.parse(input);
  const roots = [plan.red, plan.green, root].map((path) => realpathSync(path));
  const files = [...new Set(plan.testFiles)].sort();
  const hashes = roots.map((path) => fingerprint(path, files));
  if (hashes.some((hash) => hash !== hashes[0]))
    throw new Error("Test inputs changed between Red, Green and final verification");
  const snapshots = roots.map((path) => readGitDeliveryState(path, ".", plan.baseCommit));
  readGitDeliveryState(roots[0], ".", plan.baseCommit, (changed) => {
    if (!changed.length || changed.some((file) => !files.includes(file))) {
      throw new Error("Red must contain test inputs only relative to its base commit");
    }
  });
  readGitDeliveryState(roots[1], ".", snapshots[0].commit);
  readGitDeliveryState(roots[2], ".", snapshots[1].commit);

  const executable = realpathSync(plan.executable);
  const check = verificationCheck.parse({
    id: "tdd-test",
    kind: "command",
    enforcement: "block",
    program: "native-test-runner",
    args: plan.args,
    cwd: plan.cwd,
    timeoutMs: plan.timeoutMs,
    report: "test-cases",
    expectedTestIds: [plan.testId],
  });
  const phases = ["red", "green", "refactor"] as const;
  const runs = [];
  for (const [index, path] of roots.entries()) {
    const phase = phases[index];
    const expectedSnapshot = hashJson(snapshots[index]);
    const unchanged = () =>
      hashJson(readGitDeliveryState(path, ".", plan.baseCommit)) === expectedSnapshot &&
      fingerprint(path, files) === hashes[index];
    if (!unchanged()) throw new Error("Test inputs or source snapshot changed before execution");
    const [result] = await executeVerificationChecks(
      path,
      ".",
      [check],
      [],
      new Map([["native-test-runner", executable]]),
      signal,
    );
    if (!unchanged()) {
      throw new Error("Test inputs or source snapshot changed during execution");
    }
    if (result.outcome !== (phase === "red" ? "failed" : "passed") || !result.cases) {
      throw new Error(`Unexpected ${phase} test outcome: ${result.diagnostic ?? result.outcome}`);
    }
    if (phase === "red" && plan.expectedRedAssertion) {
      const target = result.cases.find(({ id }) => id === plan.testId);
      if (
        target?.outcome !== "failed" ||
        target.failure !== "assertion" ||
        target.assertionId !== plan.expectedRedAssertion
      ) {
        throw new Error("Expected Red assertion was not observed");
      }
    }
    runs.push({
      phase,
      sourceSnapshot: expectedSnapshot,
      testFingerprint: hashes[index],
      report: { cases: result.cases },
    });
  }
  const cycle = executedTddCycle.parse({ criterionId: plan.criterionId, testId: plan.testId, runs });
  return { valid: true, ...cycle, snapshots };
}
