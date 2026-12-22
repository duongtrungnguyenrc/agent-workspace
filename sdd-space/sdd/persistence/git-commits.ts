import type { DatabaseSync } from "node:sqlite";
import type { z } from "zod";
import { gitCommitApproval, gitCommitCandidate, type GitCommitCandidate } from "../contracts/git-commit.ts";

export const gitCommitSchema = `
  CREATE TABLE sdd_git_commit_candidates (
    project_id TEXT NOT NULL,
    run_id TEXT NOT NULL,
    repository_id TEXT NOT NULL,
    document TEXT NOT NULL,
    PRIMARY KEY (project_id, run_id, repository_id),
    FOREIGN KEY (project_id, run_id, repository_id)
      REFERENCES sdd_execution_worktrees(project_id, run_id, repository_id)
  ) STRICT;
  CREATE TABLE sdd_git_commit_approvals (
    project_id TEXT NOT NULL,
    run_id TEXT NOT NULL,
    repository_id TEXT NOT NULL,
    document TEXT NOT NULL,
    PRIMARY KEY (project_id, run_id, repository_id),
    FOREIGN KEY (project_id, run_id, repository_id)
      REFERENCES sdd_git_commit_candidates(project_id, run_id, repository_id)
  ) STRICT;
`;

export function createGitCommitStore(db: DatabaseSync) {
  const candidate = db.prepare(
    "SELECT document FROM sdd_git_commit_candidates WHERE project_id = ? AND run_id = ? AND repository_id = ?",
  );
  const approval = db.prepare(
    "SELECT document FROM sdd_git_commit_approvals WHERE project_id = ? AND run_id = ? AND repository_id = ?",
  );
  const insertCandidate = db.prepare("INSERT INTO sdd_git_commit_candidates VALUES (?, ?, ?, ?)");
  const insertApproval = db.prepare("INSERT INTO sdd_git_commit_approvals VALUES (?, ?, ?, ?)");
  return {
    get(project: string, runId: string, repository: string) {
      const row = candidate.get(project, runId, repository);
      return row && gitCommitCandidate.parse(JSON.parse(String(row.document)));
    },
    approval(project: string, runId: string, repository: string) {
      const row = approval.get(project, runId, repository);
      return row && gitCommitApproval.parse(JSON.parse(String(row.document)));
    },
    record(value: GitCommitCandidate) {
      const record = gitCommitCandidate.parse(value);
      const { projectId, runId, repository } = record.worktree;
      insertCandidate.run(projectId, runId, repository, JSON.stringify(record));
    },
    approve(value: z.output<typeof gitCommitApproval>) {
      const record = gitCommitApproval.parse(value);
      const { projectId, runId, repository } = record.candidate.worktree;
      insertApproval.run(projectId, runId, repository, JSON.stringify(record));
    },
  };
}
