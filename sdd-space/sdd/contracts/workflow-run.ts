import { z } from "zod";

export const workflowPhase = z.enum(["intake", "sdd", "tdd", "deliver", "completed"]);
export const workflowArtifactKind = z.enum(["intake_summary", "spec_artifact", "tdd_report", "delivery_report"]);
export const workflowRun = z.strictObject({
  id: z.string().uuid(),
  workspace_config_revision: z.string().regex(/^[0-9a-f]{64}$/),
  phase: workflowPhase,
  gate_state: z.string().nullable(),
  revision: z.number().int().positive(),
  ticket_id: z.number().int().positive().nullable(),
  workflow_version: z.number().int().positive(),
  current_artifact_id: z.string().uuid().nullable(),
  created_at: z.string(),
  updated_at: z.string(),
});
export type WorkflowRun = z.infer<typeof workflowRun>;
