import { isAbsolute } from "node:path";
import { z } from "zod";
import { fail } from "../../cli/errors.mjs";
import { id } from "../../sdd/contracts/v0.ts";
import { repositoryPath, testAssertionId, testCaseId } from "../../sdd/contracts/verification.ts";

const testInputs = z.strictObject({
  criterionId: id,
  testId: testCaseId,
  expectedRedAssertion: testAssertionId,
  command: z
    .tuple(
      [
        z
          .string()
          .max(4096)
          .refine((value) => isAbsolute(value) && !value.includes("\0"), "Use an absolute executable path"),
      ],
      z
        .string()
        .max(1024)
        .refine((value) => !value.includes("\0")),
    )
    .refine((value) => value.length <= 41, "Use at most 40 command arguments")
    .optional(),
  testFiles: z
    .array(repositoryPath.refine((path) => path !== "." && !path.split("/").includes(".git")))
    .min(1)
    .max(100),
});

export function ticketPlanTdd(plan) {
  const blocks = [...plan.matchAll(/^ {0,3}```sdd-tdd[ \t]*\r?\n([\s\S]*?)^ {0,3}```[ \t]*\r?$/gm)];
  const starts = [...plan.matchAll(/^ {0,3}```sdd-tdd[ \t]*\r?$/gm)];
  if (!starts.length) return undefined;
  if (starts.length !== 1 || blocks.length !== 1) fail("Use one complete sdd-tdd block in the ticket plan");
  let value;
  try {
    value = JSON.parse(blocks[0][1]);
  } catch {
    fail("The ticket plan sdd-tdd block must contain valid JSON");
  }
  const parsed = testInputs.safeParse(value);
  if (!parsed.success) fail(`Invalid ticket plan sdd-tdd input: ${parsed.error.issues[0].message}`);
  return parsed.data;
}
