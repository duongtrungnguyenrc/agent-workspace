import { z } from "zod";
import { id, revisionRef } from "./v0.ts";

export const repositoryPath = z
  .string()
  .max(240)
  .refine(
    (value) =>
      value === "." ||
      value.split("/").every((part) => /^[A-Za-z0-9_.-]+$/.test(part) && part !== "." && part !== ".."),
    "Use a repository-relative path",
  );

const enforcement = z.enum(["block", "warn", "off"]);
export const testCaseId = z.string().trim().min(1).max(500);
export const testAssertionId = id.max(200);

export const nativeExecutable = z
  .string()
  .max(4096)
  .refine(
    (value) => /^(?:\/|[A-Za-z]:[\\/]|\\\\)/.test(value) && !value.includes("\0"),
    "Use an absolute executable path",
  );
export const nativeArgument = z
  .string()
  .max(1024)
  .refine((value) => !value.includes("\0"));
export const nativeTddPlan = z.strictObject({
  criterionId: id,
  testId: testCaseId,
  expectedRedAssertion: testAssertionId,
  command: z
    .tuple([nativeExecutable, nativeArgument], nativeArgument)
    .refine((value) => value.length <= 41, "Use at most 40 command arguments"),
  testFiles: z
    .array(repositoryPath.refine((path) => path !== "." && !path.split("/").includes(".git")))
    .min(1)
    .max(100),
});

export const verificationCheck = z.discriminatedUnion("kind", [
  z.strictObject({
    id,
    kind: z.literal("path"),
    enforcement,
    forbiddenPaths: z
      .array(repositoryPath.refine((path) => path !== "."))
      .min(1)
      .max(100),
  }),
  z
    .strictObject({
      id,
      kind: z.literal("command"),
      enforcement,
      program: id,
      args: z
        .array(
          z
            .string()
            .max(1024)
            .refine((arg) => !arg.includes("\0")),
        )
        .max(40),
      cwd: repositoryPath,
      timeoutMs: z.int().min(10).max(120_000),
      report: z.literal("test-cases").optional(),
      expectedTestIds: z.array(testCaseId).min(1).max(1000).optional(),
      tdd: z
        .strictObject({
          criterionId: id,
          testId: testCaseId,
          expectedRedAssertion: testAssertionId.optional(),
          testFiles: z
            .array(repositoryPath.refine((path) => path !== "."))
            .min(1)
            .max(100),
        })
        .optional(),
    })
    .refine(
      (check) =>
        !check.expectedTestIds ||
        (check.report === "test-cases" && new Set(check.expectedTestIds).size === check.expectedTestIds.length),
      "Expected test IDs require a test-cases report and must be unique",
    )
    .refine(
      (check) => !check.tdd || (check.report === "test-cases" && check.enforcement === "block"),
      "TDD requires blocking per-test verification",
    ),
]);

const finding = z.strictObject({
  path: repositoryPath.optional(),
  line: z.int().positive().optional(),
  message: z.string().trim().min(1).max(1_000),
  remediation: z.string().trim().min(1).max(1_000).optional(),
});

export const verificationCommandReport = z.strictObject({
  passed: z.boolean(),
  findings: z.array(finding).max(100),
});

const testCaseResults = z
  .array(
    z.discriminatedUnion("outcome", [
      z.strictObject({ id: testCaseId, outcome: z.enum(["passed", "skipped"]) }),
      z.strictObject({
        id: testCaseId,
        outcome: z.literal("failed"),
        failure: z.enum(["assertion", "runner"]),
        assertionId: testAssertionId.optional(),
      }),
    ]),
  )
  .max(1000)
  .refine((cases) => new Set(cases.map(({ id }) => id)).size === cases.length, "Test case IDs must be unique");

export const verificationTestReport = z.strictObject({ cases: testCaseResults });

export const verificationFinding = finding.extend({
  check: id,
  severity: z.enum(["block", "warn"]),
});

export const verificationCheckResult = z.strictObject({
  id,
  enforcement,
  outcome: z.enum(["passed", "failed", "inconclusive", "skipped"]),
  diagnostic: id.optional(),
  findings: z.array(verificationFinding).max(100),
  cases: testCaseResults.optional(),
  verification: revisionRef,
  rules: z.array(revisionRef).max(100),
});
