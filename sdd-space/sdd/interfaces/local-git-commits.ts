import type { DatabaseSync } from "node:sqlite";
import { dirname, join } from "node:path";
import { redactSensitiveValue } from "../../server/security/redaction.ts";
import { gitCommitApprovalInput, gitCommitPreparationInput } from "../contracts/git-commit.ts";
import { createArtifactBlobs } from "../filesystem/artifact-blobs.ts";
import { finalizeCommitCandidate, inspectCommitCandidate, prepareCommitCandidate } from "../filesystem/git-delivery.ts";
import { createArtifacts } from "../persistence/artifacts.ts";
import { createLocalHumanCredentials } from "../persistence/local-human-credentials.ts";
import { createWorkflowRuns } from "../persistence/workflow-runs.ts";

export function localGitCommits(db: DatabaseSync, workspace: string, session: { projectId: string; token: string }) {
  const credentials = createLocalHumanCredentials(db);
  const location = db.location();
  if (!location) throw new Error("Managed commits require a persistent workspace");
  const artifacts = createArtifacts(db, createArtifactBlobs(join(dirname(location), "sdd-artifacts")));
  const workflow = createWorkflowRuns(db, undefined, artifacts);
  function authenticate() {
    const actor = credentials.authenticate(session.token);
    if (!actor || actor.projectId !== session.projectId) throw new Error("A current project credential is required");
    return actor.id;
  }
  return {
    prepare(runId: string, input: unknown) {
      const request = gitCommitPreparationInput.parse(input);
      if (redactSensitiveValue(request.message) !== request.message)
        throw new Error("The commit message contains a restricted value");
      const actor = authenticate();
      return workflow.prepareCommit(
        actor,
        session.projectId,
        runId,
        request.repository,
        request.message,
        (path, plan, item, at, prior) => {
          if (authenticate() !== actor) throw new Error("A current project credential is required");
          if (prior) {
            inspectCommitCandidate(workspace, path, prior);
            return prior;
          }
          return prepareCommitCandidate(workspace, path, plan, request.message, item, at);
        },
      );
    },
    approve(runId: string, input: unknown) {
      const request = gitCommitApprovalInput.parse(input);
      const actor = authenticate();
      return workflow.approveCommit(actor, session.projectId, runId, request, (path, candidate) => {
        if (authenticate() !== actor) throw new Error("A current project credential is required");
        finalizeCommitCandidate(workspace, path, candidate);
      });
    },
  };
}
