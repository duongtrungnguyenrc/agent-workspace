import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { z } from "zod";
import { hashJson } from "../application/content-hash.ts";
import type { evidenceRecord } from "../contracts/artifacts.ts";
import { invariantWaiver } from "../contracts/invariant-waivers.ts";

export const invariantWaiverSchema = `
  CREATE TABLE sdd_invariant_waivers (
    project_id TEXT NOT NULL REFERENCES sdd_projects(id),
    run_id TEXT NOT NULL REFERENCES sdd_workflow_runs(id),
    request_id TEXT NOT NULL,
    scope_hash TEXT NOT NULL,
    invariant_id TEXT NOT NULL,
    approved_at TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    document TEXT NOT NULL,
    PRIMARY KEY (project_id, run_id, request_id)
  ) STRICT;
  CREATE INDEX sdd_invariant_waivers_scope
    ON sdd_invariant_waivers(project_id, run_id, scope_hash, expires_at);
`;

type Waiver = z.output<typeof invariantWaiver>;
type Scope = Pick<z.output<typeof evidenceRecord>, "binding" | "configuration">;
type Grant = Omit<Waiver, "id" | "grantedAt">;
const scopeHash = ({ configuration, binding }: Scope) =>
  hashJson({ configuration, binding });
const decode = (document: unknown) =>
  invariantWaiver.parse(JSON.parse(String(document)));

export function createInvariantWaivers(db: DatabaseSync) {
  const lookup = db.prepare(`
    SELECT document FROM sdd_invariant_waivers WHERE project_id = ? AND run_id = ? AND request_id = ?
  `);
  const insert = db.prepare(`
    INSERT INTO sdd_invariant_waivers (project_id, run_id, request_id, scope_hash, invariant_id, approved_at, expires_at, document)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const active = db.prepare(`
    SELECT document FROM (
      SELECT document, row_number() OVER (
        PARTITION BY invariant_id ORDER BY approved_at DESC, rowid DESC
      ) AS latest
      FROM sdd_invariant_waivers WHERE project_id = ? AND run_id = ? AND scope_hash = ?
        AND approved_at <= ? AND expires_at > ?
    ) WHERE latest = 1
  `);
  const history = db.prepare(`
    SELECT document FROM sdd_invariant_waivers WHERE project_id = ? AND run_id = ?
    ORDER BY approved_at DESC, rowid DESC LIMIT 51 OFFSET ?
  `);
  function find(project: string, run: string, requestId: string) {
    const row = lookup.get(project, run, requestId);
    return row && decode(row.document);
  }
  return {
    find,
    // Called by the authenticated adapter inside its write transaction.
    record(requestId: string, input: Grant, now: Date) {
      const waiver = find(input.projectId, input.runId, requestId);
      if (waiver) {
        const { id: _id, grantedAt: _granted, ...original } = waiver;
        if (hashJson(original) !== hashJson(input))
          throw new Error(
            "Waiver request already refers to a different decision",
          );
        return waiver;
      }
      const created = invariantWaiver.parse({
        ...input,
        id: randomUUID(),
        grantedAt: now.toISOString(),
      });
      insert.run(
        input.projectId,
        input.runId,
        requestId,
        scopeHash(input),
        input.invariant.id,
        created.grantedAt,
        created.expiresAt,
        JSON.stringify(created),
      );
      return created;
    },
    active(project: string, run: string, scope: Scope, now: Date) {
      if (!scope.binding.executable || !scope.binding.baseCommit) return [];
      const asOf = now.toISOString();
      return active
        .all(project, run, scopeHash(scope), asOf, asOf)
        .map(({ document }) => decode(document));
    },
    history(project: string, run: string, offset: number) {
      const rows = history.all(project, run, offset);
      return {
        waivers: rows.slice(0, 50).map(({ document }) => decode(document)),
        hasMore: rows.length === 51,
      };
    },
  };
}
