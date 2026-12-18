import { z } from "zod";
import { implementationLinks, verificationBinding } from "./artifacts.ts";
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

export const gitDeliveryProvenance = z.strictObject({
  runId: id,
  executable: revisionRef,
  artifact: revisionRef,
  verificationEvidence: id,
  branch: z.string().min(1).max(1024).nullable(),
  implementations: implementationLinks.optional(),
});

export const gitDeliveryObservation = gitObservation.extend({
  delivery: gitDeliveryProvenance,
});
