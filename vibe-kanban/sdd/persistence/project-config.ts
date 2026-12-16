import type { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import { hashJson } from "../application/content-hash.ts";
import { compileProjectConfig } from "../application/project-config.ts";
import { projectConfigBundle } from "../contracts/project-config.ts";
import { id, revisionRef } from "../contracts/v0.ts";
import { createLocalProjectAuthority } from "./local-project-authority.ts";
import { writeTransaction } from "./transaction.ts";

type Ref = z.output<typeof revisionRef>;

function equal(first: Ref, second: Ref) {
  return (
    first.id === second.id &&
    first.revision === second.revision &&
    first.contentHash === second.contentHash
  );
}

export function createProjectConfigStore(db: DatabaseSync) {
  const authority = createLocalProjectAuthority(db);
  const revisions = db.prepare(`
    SELECT content_hash, document FROM sdd_config_revisions
    WHERE project_id = ? AND revision = ?
  `);
  const latest = db.prepare(
    "SELECT MAX(revision) AS revision FROM sdd_config_revisions WHERE project_id = ?",
  );
  const insert = db.prepare(`
    INSERT INTO sdd_config_revisions
      (project_id, revision, content_hash, document, actor_id, created_at)
    VALUES (?, ?, ?, ?, ?, ?)
  `);
  const existingWorkflow = db.prepare(`
    SELECT content_hash FROM sdd_workflow_definitions
    WHERE project_id = ? AND workflow_id = ? AND revision = ?
  `);
  const insertWorkflow = db.prepare(`
    INSERT INTO sdd_workflow_definitions (project_id, workflow_id, revision, content_hash)
    VALUES (?, ?, ?, ?)
  `);
  const setActive = db.prepare(
    "UPDATE sdd_projects SET configuration = ?, policy = ? WHERE id = ?",
  );
  const inspectActive = db.prepare(
    "SELECT configuration, policy FROM sdd_projects WHERE id = ?",
  );
  const audit = db.prepare(`
    INSERT INTO sdd_config_activations
      (project_id, config_revision, config_hash, previous_ref, operation, actor_id, occurred_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `);

  function requireAdmin(actorId: string, projectId: string) {
    const permitted = authority.authorize(
      id.parse(actorId),
      projectId,
      "policy.configure",
    );
    if (!permitted)
      throw new Error(
        "Project configuration management requires an authorized human administrator",
      );
    return permitted;
  }

  function policyReference(bundle: z.output<typeof projectConfigBundle>): Ref {
    const policy = bundle.manifest.policy;
    return {
      id: policy.id,
      revision: bundle.ref.revision,
      contentHash: hashJson(policy),
    };
  }

  function get(ref: Ref) {
    const row = revisions.get(ref.id, ref.revision);
    if (row?.content_hash !== ref.contentHash) return undefined;
    try {
      const bundle = projectConfigBundle.parse(
        JSON.parse(String(row.document)),
      );
      const { ref: stored, ...body } = bundle;
      return equal(stored, ref) &&
        body.manifest.project.id === ref.id &&
        body.manifest.revision === ref.revision &&
        hashJson(body) === ref.contentHash
        ? bundle
        : undefined;
    } catch (error) {
      if (error instanceof SyntaxError || error instanceof z.ZodError)
        return undefined;
      throw error;
    }
  }

  return {
    stage(actorId: string, input: unknown) {
      // Recompile even when the caller provides a bundle rather than YAML.
      const parsed = projectConfigBundle.parse(input);
      const manifest = parsed.manifest;
      const definitions = new Map(
        parsed.workflows.map(({ definition }) => [definition.id, definition]),
      );
      const files = new Map(
        manifest.workflows.map(({ id, file }) => [file, definitions.get(id)]),
      );
      const { bundle } = compileProjectConfig(manifest, files);
      if (
        !bundle ||
        !equal(parsed.ref, bundle.ref) ||
        hashJson(parsed.workflows) !== hashJson(bundle.workflows)
      ) {
        throw new Error(
          "Project configuration is invalid or its content hash does not match",
        );
      }

      return writeTransaction(db, () => {
        const ref = bundle.ref;
        requireAdmin(actorId, ref.id);
        const prior = revisions.get(ref.id, ref.revision);
        if (prior?.content_hash === ref.contentHash) {
          if (get(ref)) return ref;
          throw new Error(
            "Project configuration is invalid or its content hash does not match",
          );
        }
        if (ref.revision <= Number(latest.get(ref.id)?.revision ?? 0)) {
          throw new Error(
            "Configuration revision must advance for changed content",
          );
        }
        for (const { ref: workflow } of bundle.workflows) {
          const existing = existingWorkflow.get(
            ref.id,
            workflow.id,
            workflow.revision,
          );
          if (existing && existing.content_hash !== workflow.contentHash) {
            throw new Error(
              "A workflow revision cannot be reused for changed content",
            );
          }
          if (!existing)
            insertWorkflow.run(
              ref.id,
              workflow.id,
              workflow.revision,
              workflow.contentHash,
            );
        }
        insert.run(
          ref.id,
          ref.revision,
          ref.contentHash,
          JSON.stringify(bundle),
          actorId,
          new Date().toISOString(),
        );
        return ref;
      });
    },
    activate(
      actorId: string,
      input: z.input<typeof revisionRef>,
      expected: z.input<typeof revisionRef>,
    ) {
      const ref = revisionRef.parse(input);
      const previous = revisionRef.parse(expected);
      return writeTransaction(db, () => {
        const { configuration, policy } = requireAdmin(actorId, ref.id);
        const bundle = get(ref);
        if (!bundle)
          throw new Error(
            "Only a staged, validated configuration can be activated",
          );
        const policyRef = policyReference(bundle);
        if (equal(ref, configuration) && equal(policyRef, policy)) return ref;
        if (!equal(previous, configuration))
          throw new Error("Active configuration has changed");
        setActive.run(JSON.stringify(ref), JSON.stringify(policyRef), ref.id);
        audit.run(
          ref.id,
          ref.revision,
          ref.contentHash,
          JSON.stringify(configuration),
          ref.revision < configuration.revision ? "rollback" : "activate",
          actorId,
          new Date().toISOString(),
        );
        return ref;
      });
    },
    get(input: z.input<typeof revisionRef>) {
      return get(revisionRef.parse(input));
    },
    getActive(projectId: string) {
      const row = inspectActive.get(id.parse(projectId));
      if (!row) return undefined;
      const ref = revisionRef.parse(JSON.parse(String(row.configuration)));
      const bundle = ref.id === projectId ? get(ref) : undefined;
      const policy = revisionRef.safeParse(JSON.parse(String(row.policy)));
      return bundle &&
        policy.success &&
        equal(policy.data, policyReference(bundle))
        ? bundle
        : undefined;
    },
  };
}
