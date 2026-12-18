import { z } from "zod";
import { verificationBinding } from "./artifacts.ts";
import { contentHash, id, revisionRef } from "./v0.ts";

export const gitWorktreeInput = z.strictObject({ repository: id });

export const gitWorktree = gitWorktreeInput.extend({
  projectId: id,
  runId: id,
  configuration: revisionRef,
  context: revisionRef,
  executable: revisionRef,
  workspaceHash: contentHash,
  baseCommit: verificationBinding.shape.commit,
  branch: z.string().regex(/^sdd\/[a-f0-9]{64}$/),
});

export type GitWorktree = z.output<typeof gitWorktree>;
