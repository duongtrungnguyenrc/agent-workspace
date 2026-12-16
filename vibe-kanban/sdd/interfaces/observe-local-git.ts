import type { DatabaseSync } from "node:sqlite";
import { redactSensitiveValue } from "../../server/gateway/security.ts";
import { hashJson } from "../application/content-hash.ts";
import {
  gitObservation,
  gitObservationInput,
} from "../contracts/git-observation.ts";
import {
  readGitDeliveryState,
  readGitHead,
} from "../filesystem/git-delivery.ts";
import { createLocalHumanCredentials } from "../persistence/local-human-credentials.ts";
import { createLocalProjectAuthority } from "../persistence/local-project-authority.ts";
import { createProjectConfigStore } from "../persistence/project-config.ts";
import { createKnowledgeEntityStore } from "../persistence/knowledge-entities.ts";
import { createKnowledgeAssertionStore } from "../persistence/knowledge-assertions.ts";
import { createKnowledgeProvenanceStore } from "../persistence/knowledge-provenance.ts";
import { createSourceImports } from "../persistence/source-imports.ts";
import {
  readTransaction,
  writeTransaction,
} from "../persistence/transaction.ts";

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
  const assertions = createKnowledgeAssertionStore(db);
  const provenance = createKnowledgeProvenanceStore(db);
  const imports = createSourceImports(db);

  function visible(item: NonNullable<ReturnType<typeof entities.get>>) {
    return (item.sources ?? []).every((ref) =>
      provenance.isCurrentVisible(project, ref),
    );
  }

  function currentTarget() {
    const actor = humans.authenticate(session.token);
    if (
      !actor ||
      actor.projectId !== project ||
      !authority.authorize(actor.id, project, "proposal.prepare")
    )
      throw new Error(
        "Git observation requires a current project developer session",
      );
    const item = entities.get(project, request.workItem.id);
    if (
      item?.kind !== "work_item" ||
      hashJson(item.ref) !== hashJson(request.workItem) ||
      !visible(item)
    )
      throw new Error("Git observation requires a current, visible Work Item");
    const configuration = configurations.getActive(project);
    const repository = configuration?.manifest.repositories.find(
      ({ id }) => id === request.repository,
    );
    if (!configuration || !repository)
      throw new Error(
        "Repository is unavailable in the active project configuration",
      );
    return { actor, configuration: configuration.ref, repository };
  }

  const reviewed = readTransaction(db, currentTarget);
  let changedPaths: readonly string[] = [];
  const implementation = readGitDeliveryState(
    workspace,
    reviewed.repository.path,
    request.baseCommit,
    (paths) => {
      changedPaths = paths;
    },
  );
  if (changedPaths.length > 500)
    throw new Error("The verified diff exceeds the 500-path observation limit");
  if (changedPaths.some((path) => redactSensitiveValue(path) !== path))
    throw new Error("The verified diff contains a restricted path");

  return writeTransaction(db, () => {
    const current = currentTarget();
    if (
      hashJson(current.configuration) !== hashJson(reviewed.configuration) ||
      readGitHead(workspace, current.repository.path) !== implementation.commit
    )
      throw new Error(
        "The repository or its configuration changed while inspecting the diff",
      );

    const pathsByModule = new Map<string, Set<string>>();
    for (const { module, path: prefix } of current.repository.modulePaths ??
      []) {
      const matches = changedPaths.filter(
        (path) =>
          prefix === "." || path === prefix || path.startsWith(`${prefix}/`),
      );
      if (!matches.length) continue;
      const collected = pathsByModule.get(module) ?? new Set<string>();
      for (const path of matches) collected.add(path);
      pathsByModule.set(module, collected);
    }
    const modules = [...pathsByModule.keys()].sort().map((module) => {
      const entity = entities.get(project, module);
      if (entity?.kind !== "module" || !visible(entity))
        throw new Error("A configured module is unavailable in this project");
      return { ref: entity.ref, paths: [...pathsByModule.get(module)!].sort() };
    });
    const existingRepository = entities.get(project, current.repository.id);
    if (
      existingRepository &&
      (existingRepository.kind !== "repository" || !visible(existingRepository))
    )
      throw new Error(
        "The configured repository ID conflicts with existing project knowledge",
      );
    const repository =
      existingRepository ??
      entities.createInSnapshot(project, {
        schemaVersion: 0,
        id: current.repository.id,
        kind: "repository",
        name: current.repository.id,
      });
    const observation = gitObservation.parse({
      schemaVersion: 0,
      ...request,
      ...implementation,
      configuration: current.configuration,
      paths: [...changedPaths].sort(),
      modules,
    });
    const locator = `git:${repository.ref.id}@${implementation.commit}`;
    const source = imports.ingestInSnapshot(project, {
      provider: "git-local",
      origin: "repository",
      externalKey: hashJson({
        repository: repository.ref.id,
        workItem: request.workItem.id,
      }),
      title: `Verified Git diff ${implementation.commit}`,
      locator,
      upstreamRevision: implementation.commit,
      permissionScope: [],
      text: JSON.stringify(observation),
    });
    const targets =
      changedPaths.length > 0
        ? [repository.ref, ...modules.map(({ ref }) => ref)]
        : [];
    const touches = targets.map((object) => {
      const edgeId = `git-touch-${hashJson({ repository: repository.ref.id, workItem: request.workItem.id, target: object.id })}`;
      const previous = assertions.getCurrent(project, edgeId);
      const fields = {
        schemaVersion: 0 as const,
        predicate: "touches" as const,
        truthDomain: "implementation" as const,
        epistemicStatus: "derived" as const,
        lifecycle: "active" as const,
        freshness: "current" as const,
        origin: "source_derived" as const,
        scope: [],
        subject: request.workItem,
        object,
        provenance: [
          { snapshot: source.snapshot.ref, locator: `${locator}#${object.id}` },
        ],
      };
      if (previous) {
        if (
          !("predicate" in previous) ||
          previous.epistemicStatus !== "derived" ||
          previous.origin !== "source_derived" ||
          previous.provenance[0].snapshot.id !== source.snapshot.ref.id
        )
          throw new Error(
            "Git observation cannot revise another knowledge assertion",
          );
        const { ref: _ref, supersedes: _prior, ...body } = previous;
        if (hashJson(body) === hashJson(fields)) return previous.ref;
      }
      return assertions.saveRelationshipInSnapshot(
        project,
        { id: current.actor.id, kind: "human" },
        edgeId,
        fields,
        previous?.ref,
      ).ref;
    });
    return { observation, source, touches };
  });
}
