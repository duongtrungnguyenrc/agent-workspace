import { z } from "zod";
import { contentHash, id } from "./v0.ts";
import { testCaseId, verificationTestReport } from "./verification.ts";

const testRun = z.strictObject({
  phase: z.enum(["red", "green", "refactor"]),
  sourceSnapshot: contentHash,
  testFingerprint: contentHash,
  report: verificationTestReport,
});

export const tddCycle = z
  .strictObject({
    criterionId: id,
    testId: testCaseId,
    runs: z.tuple([testRun, testRun, testRun]),
  })
  .superRefine(({ testId, runs: [red, green, refactor] }, ctx) => {
    const phases = ["red", "green", "refactor"] as const;
    const runs = [red, green, refactor];
    for (const [index, run] of runs.entries()) {
      const target = run.report.cases.find(({ id }) => id === testId);
      const otherCasesPassed = run.report.cases.every(({ id, outcome }) => id === testId || outcome === "passed");
      const expectedOutcome =
        index === 0 ? target?.outcome === "failed" && target.failure === "assertion" : target?.outcome === "passed";

      if (run.phase !== phases[index] || !otherCasesPassed || !expectedOutcome) {
        ctx.addIssue({
          code: "custom",
          path: ["runs", index],
          message: `Invalid ${phases[index]} result for the selected test`,
        });
      }
      if (run.testFingerprint !== red.testFingerprint) {
        ctx.addIssue({
          code: "custom",
          path: ["runs", index, "testFingerprint"],
          message: "Test inputs changed since Red",
        });
      }
    }
    if (green.sourceSnapshot === red.sourceSnapshot) {
      ctx.addIssue({
        code: "custom",
        path: ["runs", 1, "sourceSnapshot"],
        message: "Green must identify the implementation snapshot",
      });
    }
  });

export const executedTddCycle = tddCycle.superRefine(({ runs }, ctx) => {
  const redCases = new Set(runs[0].report.cases.map(({ id }) => id));
  for (const [index, { report }] of runs.entries()) {
    if (report.cases.length !== redCases.size || report.cases.some(({ id }) => !redCases.has(id))) {
      ctx.addIssue({
        code: "custom",
        path: ["runs", index, "report", "cases"],
        message: "Selected test cases changed since Red",
      });
    }
  }
});
