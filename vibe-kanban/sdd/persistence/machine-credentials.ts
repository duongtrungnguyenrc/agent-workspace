import { createHash, randomBytes, randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import { machineMay, projectAction } from "../application/project-authority.ts";
import { id } from "../contracts/v0.ts";

const machineKind = z.enum(["agent", "service", "runner"]);
export const machinePrincipal = z.strictObject({
  id,
  kind: machineKind,
  credentialId: id,
});
const actions = z.array(projectAction).min(1);
const credentialRequest = z.strictObject({
  actorId: id,
  projectId: id,
  actions,
  expiresAt: z.iso.datetime({ offset: true }),
});

function digest(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

export function createMachineCredentials(db: DatabaseSync) {
  const getActor = db.prepare(
    "SELECT kind FROM sdd_local_actors WHERE id = ? AND disabled_at IS NULL",
  );
  const save = db.prepare(`
    INSERT INTO sdd_machine_credentials
      (id, token_hash, actor_id, project_id, actions, expires_at)
    VALUES (?, ?, ?, ?, ?, ?)
  `);
  const find = db.prepare(`
    SELECT c.id, c.actor_id, c.actions, a.kind
    FROM sdd_machine_credentials c
    JOIN sdd_local_actors a ON a.id = c.actor_id
    WHERE token_hash = ? AND project_id = ? AND revoked_at IS NULL
      AND expires_at > ? AND a.disabled_at IS NULL
  `);
  const revoke = db.prepare(`
    UPDATE sdd_machine_credentials SET revoked_at = ?
    WHERE id = ? AND project_id = ? AND revoked_at IS NULL
  `);
  const byPrincipal = db.prepare(`
    SELECT c.actions, a.kind FROM sdd_machine_credentials c
    JOIN sdd_local_actors a ON a.id = c.actor_id
    WHERE c.id = ? AND c.actor_id = ? AND c.project_id = ? AND c.revoked_at IS NULL
      AND c.expires_at > ? AND a.disabled_at IS NULL
  `);

  return {
    // Authorization for credential issuance belongs to the provisioning adapter.
    issue(input: z.input<typeof credentialRequest>) {
      const request = credentialRequest.parse(input);
      const permissions = [...new Set(request.actions)];
      const kind = machineKind.safeParse(getActor.get(request.actorId)?.kind);
      if (
        !kind.success ||
        permissions.some((action) => !machineMay(kind.data, action))
      ) {
        throw new Error(
          "Requested scope exceeds the machine actor's authority",
        );
      }
      const expiry = new Date(request.expiresAt);
      if (
        !Number.isFinite(expiry.getTime()) ||
        expiry.getTime() <= Date.now()
      ) {
        throw new Error("Credential expiry must be in the future");
      }
      const credentialId = randomUUID();
      const token = randomBytes(32).toString("base64url");
      save.run(
        credentialId,
        digest(token),
        request.actorId,
        request.projectId,
        JSON.stringify(permissions),
        expiry.toISOString(),
      );
      return { id: credentialId, token };
    },
    authenticate(
      token: string,
      projectId: string,
      action: z.infer<typeof projectAction>,
    ) {
      if (!/^[\w-]{43}$/.test(token)) return undefined;
      const row = find.get(digest(token), projectId, new Date().toISOString());
      if (!row) return undefined;
      const kind = machineKind.parse(row.kind);
      if (
        !machineMay(kind, action) ||
        !actions.parse(JSON.parse(String(row.actions))).includes(action)
      ) {
        return undefined;
      }
      return { id: String(row.actor_id), kind, credentialId: String(row.id) };
    },
    revoke(credentialId: string, projectId: string) {
      return (
        revoke.run(
          new Date().toISOString(),
          id.parse(credentialId),
          id.parse(projectId),
        ).changes === 1
      );
    },
    canAct(
      principal: z.infer<typeof machinePrincipal>,
      projectId: string,
      action: z.infer<typeof projectAction>,
    ) {
      const row = byPrincipal.get(
        principal.credentialId,
        principal.id,
        projectId,
        new Date().toISOString(),
      );
      return (
        !!row &&
        row.kind === principal.kind &&
        machineMay(principal.kind, action) &&
        actions.parse(JSON.parse(String(row.actions))).includes(action)
      );
    },
  };
}
