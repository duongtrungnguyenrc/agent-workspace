import type { DatabaseSync } from "node:sqlite";
import { gitWorktree, type GitWorktree } from "../contracts/git-worktree.ts";

export const gitWorktreeSchema = `
  CREATE TABLE sdd_execution_worktrees (
    project_id TEXT NOT NULL,
    run_id TEXT NOT NULL REFERENCES sdd_workflow_runs(id),
    repository_id TEXT NOT NULL,
    branch TEXT NOT NULL,
    document TEXT NOT NULL,
    PRIMARY KEY (project_id, run_id, repository_id),
    UNIQUE (project_id, repository_id, branch)
  ) STRICT;
`;

export function createGitWorktreeStore(db: DatabaseSync) {
  const lookup = db.prepare(`
    SELECT document FROM sdd_execution_worktrees
    WHERE project_id = ? AND run_id = ? AND repository_id = ?
  `);
  const owner = db.prepare(`
    SELECT run_id FROM sdd_execution_worktrees
    WHERE project_id = ? AND repository_id = ? AND branch = ?
  `);
  const list = db.prepare(`
    SELECT document FROM sdd_execution_worktrees
    WHERE project_id = ? AND run_id = ? ORDER BY repository_id
  `);
  const insert = db.prepare(
    "INSERT INTO sdd_execution_worktrees VALUES (?, ?, ?, ?, ?)",
  );

  return {
    get(project: string, runId: string, repository: string) {
      const row = lookup.get(project, runId, repository);
      return row && gitWorktree.parse(JSON.parse(String(row.document)));
    },
    owner(project: string, repository: string, branch: string) {
      return owner.get(project, repository, branch)?.run_id;
    },
    list(project: string, runId: string) {
      return list
        .all(project, runId)
        .map(({ document }) => gitWorktree.parse(JSON.parse(String(document))));
    },
    record(binding: GitWorktree) {
      const record = gitWorktree.parse(binding);
      insert.run(
        record.projectId,
        record.runId,
        record.repository,
        record.branch,
        JSON.stringify(record),
      );
    },
  };
}
