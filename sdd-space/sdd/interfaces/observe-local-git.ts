import type { DatabaseSync } from "node:sqlite";
import { redactSensitiveValue } from "../../server/security/redaction.ts";
import { hashJson } from "../application/content-hash.ts";
import { gitObservationInput } from "../contracts/git-observation.ts";
import { readGitDeliveryState, readGitHead } from "../filesystem/git-delivery.ts";
import { createLocalHumanCredentials } from "../persistence/local-human-credentials.ts";
import { createLocalProjectAuthority } from "../persistence/local-project-authority.ts";
import { createProjectConfigStore } from "../persistence/project-config.ts";
import { createKnowledgeEntityStore } from "../persistence/knowledge-entities.ts";
import { createKnowledgeProvenanceStore } from "../persistence/knowledge-provenance.ts";
import { createGitObservationStore } from "../persistence/git-observations.ts";
import { readTransaction, writeTransaction } from "../persistence/transaction.ts";

export function observeLocalGit(
  db: DatabaseSync,
  workspace: string,
  session: { projectId: string; token: string },
  input: unknown,
) {
  const project = session.projectId;
  const request = gitObservationInput.parse(input);
  const humans = createLocalHumanCredentials(db);
  const authority = createLocalProjectAuthority(db);
  const configurations = createProjectConfigStore(db);
  const entities = createKnowledgeEntityStore(db);
  const provenance = createKnowledgeProvenanceStore(db);
  const observations = createGitObservationStore(db);

  function visible(item: NonNullable<ReturnType<typeof entities.get>>) {
    return (item.sources ?? []).every((ref) => provenance.isCurrentVisible(project, ref));
  }

  function currentTarget() {
    const actor = humans.authenticate(session.token);
    if (!actor || actor.projectId !== project || !authority.authorize(actor.id, project, "proposal.prepare"))
      throw new Error("Git observation requires a current project developer session");
    const item = entities.get(project, request.workItem.id);
    if (item?.kind !== "work_item" || hashJson(item.ref) !== hashJson(request.workItem) || !visible(item))
      throw new Error("Git observation requires a current, visible Work Item");
    const configuration = configurations.getActive(project);
    const repository = configuration?.manifest.repositories.find(({ id }) => id === request.repository);
    if (!configuration || !repository) throw new Error("Repository is unavailable in the active project configuration");
    return { actor, configuration: configuration.ref, repository };
  }

  const reviewed = readTransaction(db, currentTarget);
  let changedPaths: readonly string[] = [];
  const implementation = readGitDeliveryState(workspace, reviewed.repository.path, request.baseCommit, (paths) => {
    changedPaths = paths;
  });
  if (changedPaths.length > 500) throw new Error("The verified diff exceeds the 500-path observation limit");
  if (changedPaths.some((path) => redactSensitiveValue(path) !== path))
    throw new Error("The verified diff contains a restricted path");

  return writeTransaction(db, () => {
    const current = currentTarget();
    if (
      hashJson(current.configuration) !== hashJson(reviewed.configuration) ||
      readGitHead(workspace, current.repository.path) !== implementation.commit
    )
      throw new Error("The repository or its configuration changed while inspecting the diff");

    return observations.record(project, current.actor.id, current.repository, {
      ...request,
      ...implementation,
      configuration: current.configuration,
      paths: changedPaths,
    });
  });
}
