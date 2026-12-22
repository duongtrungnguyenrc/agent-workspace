import { createHash, randomBytes, randomUUID } from "node:crypto";
import { z } from "zod";
import { recordAudit } from "../../server/security/audit.ts";
import type { DatabaseSync } from "node:sqlite";
import { id } from "../contracts/v0.ts";
import { createLocalProjectAuthority } from "./local-project-authority.ts";
import { writeTransaction } from "./transaction.ts";

export const localTokenFormat = /^sddh_[A-Za-z0-9_-]{43}$/;

const memberHandle = z.string().regex(/^[a-z0-9][a-z0-9._-]{0,63}$/);
const memberRole = z.enum(["viewer", "developer", "approver"]);
type Session = { projectId: string; token: string };

function digest(token: string) {
  return createHash("sha256").update(token).digest("hex");
}

export function createLocalHumanCredentials(db: DatabaseSync) {
  const authority = createLocalProjectAuthority(db);
  const findProject = db.prepare("SELECT id FROM sdd_projects WHERE id = ?");
  const insert = db.prepare(`
    INSERT INTO sdd_local_human_credentials
      (id, project_id, actor_id, token_hash, expires_at)
    VALUES (?, ?, ?, ?, ?)
  `);
  const find = db.prepare(`
    SELECT c.id, c.actor_id, c.project_id
    FROM sdd_local_human_credentials c
    JOIN sdd_local_actors a ON a.id = c.actor_id
    WHERE c.token_hash = ? AND c.revoked_at IS NULL AND c.expires_at > ?
      AND a.kind = 'human' AND a.disabled_at IS NULL
  `);
  const revoke = db.prepare(`
    UPDATE sdd_local_human_credentials SET revoked_at = ?
    WHERE id = ? AND project_id = ? AND actor_id = ? AND revoked_at IS NULL
  `);

  const existingActor = db.prepare("SELECT 1 FROM sdd_local_actors WHERE id = ?");
  const revokeMember = db.prepare(`
    UPDATE sdd_local_human_credentials SET revoked_at = ?
    WHERE project_id = ? AND actor_id = ? AND revoked_at IS NULL AND expires_at > ?
  `);

  function authenticate(token: string) {
    if (!localTokenFormat.test(token)) return undefined;
    const found = find.get(digest(token), new Date().toISOString());
    return (
      found && {
        kind: "human" as const,
        id: String(found.actor_id),
        projectId: String(found.project_id),
        credentialId: String(found.id),
      }
    );
  }

  function administrator(session: Session) {
    const actor = authenticate(session.token);
    if (
      !actor ||
      actor.projectId !== session.projectId ||
      !authority.authorize(actor.id, actor.projectId, "identity.manage")
    ) {
      throw new Error("Member session management requires a current project administrator session");
    }
    return actor;
  }

  function issue(projectId: string, actorId: string, publish: (token: string) => void) {
    const token = `sddh_${randomBytes(32).toString("base64url")}`;
    const expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
    insert.run(randomUUID(), projectId, actorId, digest(token), expiresAt);
    publish(token);
    return { projectId, actorId, expiresAt };
  }

  function ownerId(project: string) {
    return id.parse(`${project}:owner`);
  }

  function ensureOwner(project: string) {
    const owner = ownerId(project);
    if (!findProject.get(project)) {
      const pending = { id: project, revision: 1, contentHash: "0".repeat(64) };
      authority.putProject({ id: project, configuration: pending, policy: pending });
      authority.createActor({ id: owner, kind: "human" });
      for (const role of ["project_admin", "developer", "approver"] as const) {
        authority.grantRole(owner, project, role);
      }
    }
    return owner;
  }

  return {
    // Only the trusted workspace adapter supplies this project ID.
    workspaceOwner(projectId: string) {
      const project = id.parse(projectId);
      const owner = findProject.get(project) ? ownerId(project) : writeTransaction(db, () => ensureOwner(project));
      return authority.authorize(owner, project, "project.read")
        ? { kind: "human" as const, id: owner, projectId: project }
        : undefined;
    },
    provisionOwner(projectId: string, publish: (token: string) => void) {
      const project = id.parse(projectId);
      return writeTransaction(db, () => {
        const owner = ensureOwner(project);
        if (!authority.authorize(owner, project, "policy.configure")) {
          throw new Error("Owner provisioning is unavailable for this project");
        }
        return issue(project, owner, publish);
      });
    },
    provisionMember(session: Session, handle: string, requestedRole: string, publish: (token: string) => void) {
      const member = memberHandle.parse(handle);
      const role = memberRole.parse(requestedRole);
      return writeTransaction(db, () => {
        const operator = administrator(session);
        const projectId = operator.projectId;
        const actorId = `${projectId}:member:${member}`;
        if (existingActor.get(actorId)) {
          const roles = authority.roles(actorId, projectId);
          if (roles.length !== 1 || roles[0] !== role)
            throw new Error("Existing member must be active and have the requested role");
        } else {
          authority.createActor({ id: actorId, kind: "human" });
          authority.grantRole(actorId, projectId, role);
        }
        const issued = issue(projectId, actorId, publish);
        recordAudit(db, {
          action: "sdd.identity.member_session_issued",
          status: "succeeded",
          actor: operator.id,
          detail: {
            projectId,
            memberActorId: actorId,
            role,
            expiresAt: issued.expiresAt,
          },
        });
        return { ...issued, role };
      });
    },
    revokeMemberSessions(session: Session, handle: string) {
      const member = memberHandle.parse(handle);
      return writeTransaction(db, () => {
        const operator = administrator(session);
        const projectId = operator.projectId;
        const actorId = `${projectId}:member:${member}`;
        const now = new Date().toISOString();
        const revokedSessions = Number(revokeMember.run(now, projectId, actorId, now).changes);
        recordAudit(db, {
          action: "sdd.identity.member_sessions_revoked",
          status: "succeeded",
          actor: operator.id,
          detail: { projectId, memberActorId: actorId, revokedSessions },
        });
        return { projectId, actorId, revokedSessions };
      });
    },
    authenticate,
    revoke(credentialId: string, projectId: string, actorId: string) {
      return revoke.run(new Date().toISOString(), credentialId, projectId, actorId).changes === 1;
    },
  };
}
