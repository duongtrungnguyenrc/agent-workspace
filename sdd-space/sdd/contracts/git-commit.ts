import { z } from "zod";
import { gitWorktree } from "./git-worktree.ts";
import { verificationBinding } from "./artifacts.ts";
import { contentHash, id } from "./v0.ts";

export const gitCommitPreparationInput = z.strictObject({
  repository: id,
  message: z
    .string()
    .trim()
    .min(1)
    .max(300)
    .refine((message) => !/[\r\n\0]/.test(message), "Use a single-line commit summary"),
});
export const gitCommitCandidate = z.strictObject({
  worktree: gitWorktree,
  message: gitCommitPreparationInput.shape.message,
  commit: verificationBinding.shape.commit,
  tree: verificationBinding.shape.commit,
  diffHash: contentHash,
  paths: z.array(z.string().min(1)).min(1).max(500),
});
export const gitCommitApprovalInput = z.strictObject({
  repository: id,
  commit: verificationBinding.shape.commit,
  verificationEvidence: id,
});
export const gitCommitApproval = z.strictObject({
  candidate: gitCommitCandidate,
  verificationEvidence: id,
  approver: id,
  approvedAt: z.iso.datetime(),
});
export type GitCommitCandidate = z.output<typeof gitCommitCandidate>;
