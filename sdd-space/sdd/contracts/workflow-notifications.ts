import { z } from "zod";
import { id, revisionRef } from "./v0.ts";

export const workflowNotificationKind = z.enum(["approval", "approval_expired", "held", "failed"]);
export const workflowNotificationKey = z.strictObject({
  runId: id,
  eventSequence: z.int().positive(),
  kind: workflowNotificationKind,
});
export const workflowNotification = workflowNotificationKey.extend({
  workItem: revisionRef,
  title: z.string(),
  step: id,
  ordinal: z.int().positive(),
  occurredAt: z.iso.datetime(),
  deadline: z.iso.datetime().optional(),
  delivery: z.enum(["unread", "acknowledged"]),
  acknowledgedAt: z.iso.datetime().optional(),
});
export const workflowNotificationPage = z.strictObject({
  unread: z.int().nonnegative(),
  hasMore: z.boolean(),
  notifications: z.array(workflowNotification).max(100),
});
export const workflowNotificationQuery = z.strictObject({
  offset: z.string().regex(/^\d+$/).transform(Number).pipe(z.int().nonnegative()).optional(),
});
export type WorkflowNotification = z.output<typeof workflowNotification>;
export type WorkflowNotificationKey = z.output<typeof workflowNotificationKey>;
