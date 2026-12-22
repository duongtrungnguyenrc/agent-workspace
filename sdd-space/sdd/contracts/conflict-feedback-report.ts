import { z } from "zod";
import { id, revisionRef } from "./v0.ts";
import { conflictSensitivity } from "./conflict-candidates.ts";

const timestamp = z.iso.datetime({ offset: true });
export const conflictFeedbackReportInput = z
  .strictObject({
    from: timestamp,
    to: timestamp,
    offset: z.int().nonnegative().default(0),
  })
  .refine(({ from, to }) => Date.parse(from) < Date.parse(to), {
    path: ["to"],
    message: "The end of the report period must follow its start",
  });

const count = z.int().nonnegative();
const feedbackGroup = z.strictObject({
  day: z.iso.date(),
  configuration: revisionRef,
  ruleVersion: id,
  classification: z.enum(["intent_intent", "intent_implementation", "implementation_implementation", "claim_evidence"]),
  severity: z.enum(["blocking", "advisory"]),
  rankScore: z.int().min(0).max(100).optional(),
  sensitivity: conflictSensitivity.optional(),
  actions: count,
  confirmed: count,
  dismissed: count,
  resolved: count,
  dismissalRate: z.number().min(0).max(1).nullable(),
});

export const conflictFeedbackReport = z.strictObject({
  projectId: id,
  from: timestamp,
  to: timestamp,
  offset: count,
  groups: z.array(feedbackGroup).max(100),
  hasMore: z.boolean(),
  legacyUnversionedResolutions: count,
});
