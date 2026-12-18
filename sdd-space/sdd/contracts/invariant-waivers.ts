import { z } from "zod";
import { verificationBinding } from "./artifacts.ts";
import { id, revisionRef } from "./v0.ts";

export const invariantWaiverInput = z.strictObject({
  requestId: id.max(100),
  invariant: revisionRef,
  repository: id,
  baseCommit: verificationBinding.shape.commit,
  rationale: z.string().trim().min(1).max(4000),
  expiresAt: z.iso.datetime({ offset: true }),
});

export const invariantWaiver = z.strictObject({
  id,
  projectId: id,
  runId: id,
  configuration: revisionRef,
  invariant: revisionRef,
  binding: verificationBinding.extend({
    baseCommit: verificationBinding.shape.commit,
    executable: revisionRef,
  }),
  approver: id,
  rationale: invariantWaiverInput.shape.rationale,
  grantedAt: z.iso.datetime(),
  expiresAt: z.iso.datetime(),
});

export const waiverSummary = invariantWaiver.pick({
  id: true,
  approver: true,
  rationale: true,
  expiresAt: true,
});
