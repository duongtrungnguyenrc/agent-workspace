import type { DatabaseSync } from "node:sqlite";
import { gitWorktreeInput } from "../contracts/git-worktree.ts";
import {
  gitWorkspaceIdentity,
  inspectGitWorktree,
  prepareGitWorktree,
} from "../filesystem/git-delivery.ts";
import { createLocalHumanCredentials } from "../persistence/local-human-credentials.ts";
import { createWorkflowRuns } from "../persistence/workflow-runs.ts";

export function prepareLocalWorktree(
  db: DatabaseSync,
  workspace: string,
  session: { projectId: string; token: string },
  runId: string,
  input: unknown,
) {
  const request = gitWorktreeInput.parse(input);
  const credentials = createLocalHumanCredentials(db);
  const actor = credentials.authenticate(session.token);
  if (!actor || actor.projectId !== session.projectId)
    throw new Error("A current project credential is required");
  return createWorkflowRuns(db).prepareWorktree(
    actor.id,
    session.projectId,
    runId,
    request.repository,
    gitWorkspaceIdentity(workspace),
    (path, plan, recorded) => {
      if (credentials.authenticate(session.token)?.id !== actor.id)
        throw new Error("A current project credential is required");
      return recorded
        ? inspectGitWorktree(workspace, path, plan)
        : prepareGitWorktree(workspace, path, plan);
    },
  );
}
