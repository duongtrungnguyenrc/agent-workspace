import { z } from "zod";
import { verificationBinding } from "./artifacts.ts";
import { id, revisionRef } from "./v0.ts";

export const gitObservationInput = z.strictObject({
  repository: id,
  workItem: revisionRef,
  baseCommit: verificationBinding.shape.commit,
});

export const gitObservation = gitObservationInput.extend({
  schemaVersion: z.literal(0),
  configuration: revisionRef,
  commit: verificationBinding.shape.commit,
  diffHash: verificationBinding.shape.diffHash,
  paths: z.array(z.string().min(1)).max(500),
  modules: z
    .array(
      z.strictObject({
        ref: revisionRef,
        paths: z.array(z.string().min(1)).min(1).max(500),
      }),
    )
    .max(100),
});
