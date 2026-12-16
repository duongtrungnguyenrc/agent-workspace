import type { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import type { ApprovalAuthority } from "../application/approve-agent-ticket.ts";
import {
  actorKind,
  humanMay,
  projectAction,
  projectRole,
} from "../application/project-authority.ts";
import { id, revisionRef } from "../contracts/v0.ts";

const project = z.strictObject({
  id,
  policy: revisionRef,
  configuration: revisionRef,
});
const actor = z.strictObject({ id, kind: actorKind });

export function createLocalProjectAuthority(db: DatabaseSync) {
  const putProject = db.prepare(`
    INSERT INTO sdd_projects (id, policy, configuration) VALUES (?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET policy = excluded.policy, configuration = excluded.configuration
  `);
  const createActor = db.prepare(
    "INSERT INTO sdd_local_actors (id, kind) VALUES (?, ?)",
  );
  const disableActor = db.prepare(
    "UPDATE sdd_local_actors SET disabled_at = ? WHERE id = ? AND disabled_at IS NULL",
  );
  const grantRole = db.prepare(`
    INSERT INTO sdd_project_memberships (project_id, actor_id, role)
    SELECT ?, id, ? FROM sdd_local_actors
    WHERE id = ? AND kind = 'human' AND disabled_at IS NULL
    ON CONFLICT(project_id, actor_id, role) DO NOTHING
  `);
  const revokeRole = db.prepare(
    "DELETE FROM sdd_project_memberships WHERE project_id = ? AND actor_id = ? AND role = ?",
  );
  const memberships = db.prepare(`
    SELECT m.role, p.policy, p.configuration
    FROM sdd_project_memberships m
    JOIN sdd_local_actors a ON a.id = m.actor_id
    JOIN sdd_projects p ON p.id = m.project_id
    WHERE m.actor_id = ? AND m.project_id = ? AND a.kind = 'human' AND a.disabled_at IS NULL
  `);

  function authorize(
    actorId: string,
    projectId: string,
    action: z.infer<typeof projectAction>,
  ) {
    const decision = memberships.all(actorId, projectId).find((membership) => {
      const role = projectRole.safeParse(membership.role);
      return role.success && humanMay(role.data, action);
    });
    if (!decision) return undefined;
    return {
      policy: revisionRef.parse(JSON.parse(String(decision.policy))),
      configuration: revisionRef.parse(
        JSON.parse(String(decision.configuration)),
      ),
    };
  }

  const approvalAuthority: ApprovalAuthority = {
    resolve: (actorId, projectId) =>
      authorize(actorId, projectId, "ticket.approve"),
  };

  return {
    approvalAuthority,
    authorize,
    roles(actorId: string, projectId: string) {
      return memberships
        .all(actorId, projectId)
        .map(({ role }) => projectRole.parse(role));
    },
    // These operations are for trusted provisioning code. User-facing
    // adapters must check administration rights before invoking them.
    putProject(input: z.input<typeof project>) {
      const record = project.parse(input);
      putProject.run(
        record.id,
        JSON.stringify(record.policy),
        JSON.stringify(record.configuration),
      );
    },
    createActor(input: z.input<typeof actor>) {
      const record = actor.parse(input);
      createActor.run(record.id, record.kind);
    },
    disableActor(actorId: string) {
      disableActor.run(new Date().toISOString(), id.parse(actorId));
    },
    grantRole(
      actorId: string,
      projectId: string,
      role: z.infer<typeof projectRole>,
    ) {
      return (
        grantRole.run(
          id.parse(projectId),
          projectRole.parse(role),
          id.parse(actorId),
        ).changes === 1
      );
    },
    revokeRole(
      actorId: string,
      projectId: string,
      role: z.infer<typeof projectRole>,
    ) {
      return (
        revokeRole.run(
          id.parse(projectId),
          id.parse(actorId),
          projectRole.parse(role),
        ).changes === 1
      );
    },
  };
}
