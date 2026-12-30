import { z } from "zod";

export const workspaceApprovals = z.strictObject({
  sdd_review: z.boolean(),
  local_review: z.boolean(),
  pr_review: z.boolean(),
});

export const workspaceStorage = z.strictObject({
  // Workspace-relative paths are resolved from the workspace root. Absolute paths
  // are supported for installations that keep SQLite outside the checkout.
  database: z.string().min(1),
});

export const workspaceConfig = z.strictObject({
  version: z.literal(1),
  sources: z.array(z.string().min(1)),
  approvals: workspaceApprovals,
  storage: workspaceStorage.optional(),
  parallel: z.strictObject({ command: z.array(z.string().min(1)).min(1).max(32) }).optional(),
  delivery: z.strictObject({ command: z.array(z.string().min(1)).min(1).max(32) }).optional(),
});

export type WorkspaceConfig = z.infer<typeof workspaceConfig>;

export const defaultWorkspaceConfig: WorkspaceConfig = {
  version: 1,
  sources: [],
  approvals: { sdd_review: true, local_review: true, pr_review: true },
  storage: { database: ".sdd-space/workspace.sqlite" },
};

export function canonicalWorkspaceConfig(config: WorkspaceConfig) {
  return JSON.stringify({
    version: config.version,
    sources: [...config.sources].sort(),
    ...(config.delivery && { delivery: config.delivery }),
    ...(config.parallel && { parallel: config.parallel }),
    approvals: {
      local_review: config.approvals.local_review,
      pr_review: config.approvals.pr_review,
      sdd_review: config.approvals.sdd_review,
    },
    ...(config.storage && { storage: config.storage }),
  });
}
