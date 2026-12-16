import { DatabaseSync, type SQLOutputValue } from "node:sqlite";
import { createHash } from "node:crypto";
import { z } from "zod";
import { redactSensitiveValue } from "../../server/gateway/security.ts";
import { hashJson } from "../application/content-hash.ts";
import type { contextBundle, revisionRef } from "../contracts/v0.ts";
import type { historicalContext } from "../contracts/local-api.ts";
import { createContextDiscovery } from "./context-discovery.ts";
import { applySddMigrations } from "./migrations.ts";

const format = 1;
const byteLimit = 2 * 1024 * 1024;
const rowLimit = 4096;
const graphTables = [
  ["sdd_knowledge_entities", "entity_id"],
  ["sdd_knowledge_entity_revisions", "entity_id, revision"],
  ["sdd_source_snapshots", "source_id, revision"],
  ["sdd_source_refreshes", "source_id"],
  ["sdd_knowledge_assertions", "assertion_id, revision"],
  ["sdd_knowledge_citations", "assertion_id, assertion_revision, ordinal"],
  ["sdd_knowledge_evidence_refs", "evidence_id, revision"],
] as const;
const rowSchema = z.record(
  z.string(),
  z.union([z.string(), z.number(), z.null()]),
);
const tablesSchema = z
  .object(
    Object.fromEntries(
      graphTables.map(([name]) => [name, rowSchema.array().max(rowLimit)]),
    ),
  )
  .strict();
const snapshotSchema = z.strictObject({
  tables: tablesSchema,
  restrictedLocators: z.array(z.string().regex(/^[a-f0-9]{64}$/)).max(rowLimit),
});
type Ref = z.output<typeof revisionRef>;
type Bundle = z.output<typeof contextBundle>;
type Reanalysis = z.output<typeof historicalContext>["reanalysis"];

function checksum(document: string) {
  return createHash("sha256").update(document).digest("hex");
}

function insertRows(
  db: DatabaseSync,
  table: string,
  rows: ReadonlyArray<Record<string, SQLOutputValue>>,
  project: string,
) {
  const columns = db
    .prepare(`PRAGMA table_info(${table})`)
    .all()
    .map(({ name }) => String(name));
  const insert = db.prepare(
    `INSERT INTO ${table} (${columns.join(", ")}) VALUES (${columns.map(() => "?").join(", ")})`,
  );
  for (const row of rows) {
    if (
      row.project_id !== project ||
      Object.keys(row).length !== columns.length ||
      columns.some((column) => !Object.hasOwn(row, column))
    )
      throw new Error(
        "Replay input does not match the project or archive format",
      );
    insert.run(...columns.map((column) => row[column]));
  }
}

export function createContextReplay(db: DatabaseSync) {
  const readers = graphTables.map(
    ([table, order]) =>
      [
        table,
        db.prepare(
          `SELECT * FROM ${table} WHERE project_id = ? ORDER BY ${order}`,
        ),
      ] as const,
  );
  const write = db.prepare(
    "INSERT OR IGNORE INTO sdd_context_replay_graphs VALUES (?, ?, ?)",
  );
  const read = db.prepare(`
    SELECT document FROM sdd_context_replay_graphs
    WHERE project_id = ? AND content_hash = ? AND length(CAST(document AS BLOB)) <= ?
  `);
  const configuration = db.prepare(`
    SELECT * FROM sdd_config_revisions WHERE project_id = ? AND revision = ? AND content_hash = ?
  `);

  return {
    // The caller holds the same snapshot used to validate discovery.
    capture(
      project: string,
      asOf: string,
    ): NonNullable<Bundle["reanalysisInputs"]> {
      let remainingRows = rowLimit;
      let remainingBytes = byteLimit;
      const tables: Record<string, Record<string, SQLOutputValue>[]> = {};
      const restrictedLocators = new Set<string>();
      function recordLocator(locator: unknown) {
        if (
          typeof locator === "string" &&
          redactSensitiveValue(locator) !== locator
        )
          restrictedLocators.add(checksum(locator));
      }
      for (const [table, reader] of readers) {
        const rows: Record<string, SQLOutputValue>[] = [];
        for (const row of reader.iterate(project)) {
          remainingRows--;
          remainingBytes -= Buffer.byteLength(JSON.stringify(row)) + 1;
          if (remainingRows < 0 || remainingBytes < 0)
            return { state: "capture_limit" };
          if (table === "sdd_knowledge_citations") recordLocator(row.locator);
          if (table === "sdd_knowledge_evidence_refs")
            recordLocator(JSON.parse(String(row.document)).provenance?.locator);
          rows.push(row);
        }
        tables[table] = rows;
      }
      const document = JSON.stringify({
        tables,
        restrictedLocators: [...restrictedLocators].sort(),
      });
      if (Buffer.byteLength(document) > byteLimit)
        return { state: "capture_limit" };
      const graphHash = checksum(document);
      write.run(project, graphHash, document);
      return { state: "archived", format, asOf, graphHash };
    },
    reanalyze(project: string, config: Ref, bundle: Bundle): Reanalysis {
      const { ref: _ref, reanalysisInputs: inputs, ...original } = bundle;
      if (!inputs) return { status: "unavailable", reason: "legacy_context" };
      if (inputs.state === "capture_limit")
        return { status: "unavailable", reason: "capture_limit" };
      if (inputs.format !== format)
        return { status: "unavailable", reason: "unsupported_format" };
      const row = read.get(project, inputs.graphHash, byteLimit);
      const configRow = configuration.get(
        project,
        config.revision,
        config.contentHash,
      );
      if (
        typeof row?.document !== "string" ||
        checksum(row.document) !== inputs.graphHash ||
        !configRow
      )
        return { status: "unavailable", reason: "archive_integrity" };

      const isolated = new DatabaseSync(":memory:", {
        enableForeignKeyConstraints: false,
      });
      try {
        const { tables, restrictedLocators } = snapshotSchema.parse(
          JSON.parse(row.document),
        );
        const blocked = new Set(restrictedLocators);
        applySddMigrations(isolated);
        for (const [table] of graphTables)
          insertRows(isolated, table, tables[table], project);
        insertRows(isolated, "sdd_config_revisions", [configRow], project);
        const rediscovered = createContextDiscovery(isolated).inSnapshot(
          project,
          bundle.workItem,
          config,
          inputs.asOf,
          (locator) => blocked.has(checksum(locator)),
        );
        return {
          status:
            hashJson(original) === hashJson(rediscovered)
              ? "matched"
              : "mismatch",
          asOf: inputs.asOf,
        };
      } catch {
        return { status: "unavailable", reason: "reanalysis_failed" };
      } finally {
        isolated.close();
      }
    },
  };
}
