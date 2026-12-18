import type { DatabaseSync } from "node:sqlite";
import type { z } from "zod";
import { redactSensitiveValue } from "../../server/security/redaction.ts";
import { hashJson } from "../application/content-hash.ts";
import { gitObservation, gitDeliveryObservation, type gitDeliveryProvenance } from "../contracts/git-observation.ts";
import type { ProjectConfigBundle } from "../contracts/project-config.ts";
import { createKnowledgeEntityStore } from "./knowledge-entities.ts";
import { createKnowledgeAssertionStore } from "./knowledge-assertions.ts";
import { createKnowledgeProvenanceStore } from "./knowledge-provenance.ts";
import { createSourceImports } from "./source-imports.ts";

type Observation = Omit<z.output<typeof gitObservation>, "schemaVersion" | "modules" | "paths"> & {
  paths: readonly string[];
  delivery?: z.output<typeof gitDeliveryProvenance>;
};
type Repository = ProjectConfigBundle["manifest"]["repositories"][number];

export function modulesForGitPaths(configured: Repository, paths: readonly string[]) {
  const pathsByModule = new Map<string, Set<string>>();
  for (const { module, path: prefix } of configured.modulePaths ?? []) {
    const matches = paths.filter((path) => prefix === "." || path === prefix || path.startsWith(`${prefix}/`));
    if (!matches.length) continue;
    const collected = pathsByModule.get(module) ?? new Set<string>();
    for (const path of matches) collected.add(path);
    pathsByModule.set(module, collected);
  }
  return pathsByModule;
}

// Both callers obtain the Git observations from a trusted adapter. The caller
// owns the transaction that commits the source and all derived graph edges.
export function createGitObservationStore(db: DatabaseSync) {
  const entities = createKnowledgeEntityStore(db);
  const assertions = createKnowledgeAssertionStore(db);
  const provenance = createKnowledgeProvenanceStore(db);
  const imports = createSourceImports(db);
  function visible(project: string, item: NonNullable<ReturnType<typeof entities.get>>) {
    return (item.sources ?? []).every((ref) => provenance.isCurrentVisible(project, ref));
  }

  return {
    record(project: string, actorId: string, configured: Repository, input: Observation) {
      if (
        input.repository !== configured.id ||
        input.paths.length > 500 ||
        input.paths.some((path) => redactSensitiveValue(path) !== path)
      )
        throw new Error("The verified Git observation exceeds its configured repository or path limits");
      const item = entities.get(project, input.workItem.id);
      if (item?.kind !== "work_item" || hashJson(item.ref) !== hashJson(input.workItem) || !visible(project, item))
        throw new Error("Git observation requires a current, visible Work Item");

      const pathsByModule = modulesForGitPaths(configured, input.paths);
      const modules = [...pathsByModule.keys()].sort().map((module) => {
        const entity = entities.get(project, module);
        if (entity?.kind !== "module" || !visible(project, entity))
          throw new Error("A configured module is unavailable in this project");
        return {
          ref: entity.ref,
          paths: [...pathsByModule.get(module)!].sort(),
        };
      });
      const existingRepository = entities.get(project, configured.id);
      if (existingRepository && (existingRepository.kind !== "repository" || !visible(project, existingRepository)))
        throw new Error("The configured repository ID conflicts with existing project knowledge");
      const repository =
        existingRepository ??
        entities.createInSnapshot(project, {
          schemaVersion: 0,
          id: configured.id,
          kind: "repository",
          name: configured.id,
        });
      const { delivery, ...base } = input;
      const observation = gitObservation.parse({
        schemaVersion: 0,
        ...base,
        paths: [...input.paths].sort(),
        modules,
      });
      const identity = {
        repository: repository.ref.id,
        workItem: input.workItem.id,
        ...(delivery && { delivery: delivery.runId }),
      };
      const locator = `git:${repository.ref.id}@${input.commit}`;
      const record = delivery ? gitDeliveryObservation.parse({ ...observation, delivery }) : observation;
      const source = imports.ingestInSnapshot(project, {
        provider: delivery ? "git-local-delivery" : "git-local",
        origin: "repository",
        externalKey: hashJson(identity),
        title: `Verified Git ${delivery ? "delivery" : "diff"} ${input.commit}`,
        locator,
        upstreamRevision: input.commit,
        permissionScope: [],
        text: JSON.stringify(record),
      });
      const targets = input.paths.length ? [repository.ref, ...modules.map(({ ref }) => ref)] : [];
      const touches = targets.map((object) => {
        const edgeId = `git-touch-${hashJson({ ...identity, target: object.id })}`;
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
          subject: input.workItem,
          object,
          provenance: [
            {
              snapshot: source.snapshot.ref,
              locator: `${locator}#${object.id}`,
            },
          ],
        };
        if (previous) {
          if (
            !("predicate" in previous) ||
            previous.epistemicStatus !== "derived" ||
            previous.origin !== "source_derived" ||
            previous.provenance[0].snapshot.id !== source.snapshot.ref.id
          )
            throw new Error("Git observation cannot revise another knowledge assertion");
          const { ref: _ref, supersedes: _prior, ...body } = previous;
          if (hashJson(body) === hashJson(fields)) return previous.ref;
        }
        return assertions.saveRelationshipInSnapshot(
          project,
          { id: actorId, kind: "human" },
          edgeId,
          fields,
          previous?.ref,
        ).ref;
      });
      const implementsRefs = [];
      for (const association of delivery?.implementations ?? []) {
        const implementation = targets.find(({ id }) => id === association.implementation);
        const intent = entities.get(project, association.intent.id);
        if (
          !implementation ||
          !intent ||
          hashJson(intent.ref) !== hashJson(association.intent) ||
          !visible(project, intent)
        )
          throw new Error(
            "Implementation association requires a touched entity and the current visible intent revision",
          );
        const edgeId = `git-implements-${hashJson({ ...identity, implementation, intent: intent.ref })}`;
        const previous = assertions.getCurrent(project, edgeId);
        const fields = {
          schemaVersion: 0 as const,
          predicate: "implements" as const,
          truthDomain: "implementation" as const,
          epistemicStatus: "confirmed" as const,
          lifecycle: "active" as const,
          freshness: "current" as const,
          origin: "explicit" as const,
          scope: [],
          subject: implementation,
          object: intent.ref,
          provenance: [{ snapshot: source.snapshot.ref, locator }],
        };
        if (previous) {
          const { ref, supersedes: _supersedes, ...body } = previous;
          if (hashJson(body) !== hashJson(fields))
            throw new Error("Git delivery cannot change an existing implementation assertion");
          implementsRefs.push(ref);
        } else {
          implementsRefs.push(
            assertions.saveRelationshipInSnapshot(project, { id: actorId, kind: "human" }, edgeId, fields).ref,
          );
        }
      }
      return {
        observation: record,
        source,
        touches,
        ...(implementsRefs.length && { implements: implementsRefs }),
      };
    },
  };
}
