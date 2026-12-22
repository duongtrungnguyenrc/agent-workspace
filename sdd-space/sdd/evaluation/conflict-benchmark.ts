import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { performance } from "node:perf_hooks";
import { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import { hashJson } from "../application/content-hash.ts";
import { createKnowledgeAssertionStore } from "../persistence/knowledge-assertions.ts";
import { createKnowledgeConflictDetector } from "../persistence/knowledge-conflicts.ts";
import { createKnowledgeEntityStore } from "../persistence/knowledge-entities.ts";
import { createKnowledgeProvenanceStore } from "../persistence/knowledge-provenance.ts";
import { createLocalProjectAuthority } from "../persistence/local-project-authority.ts";
import { applySddMigrations } from "../persistence/migrations.ts";
import { writeTransaction } from "../persistence/transaction.ts";
import { conflictCorpus, type ConflictCase } from "./conflict-corpus.ts";

const classification = z.enum([
  "intent_intent",
  "intent_implementation",
  "implementation_implementation",
  "claim_evidence",
]);
const label = z.strictObject({
  id: z.string().min(1),
  split: z.enum(["development", "evaluation"]),
  class: classification,
  conflict: z.tuple([z.string(), z.string()]).nullable(),
  reason: z.string().optional(),
});
const datasetSchema = z.strictObject({
  version: z.literal(1),
  cases: z.array(label).min(1),
});
const asOf = "2026-01-01T00:00:00Z";
const actor = { id: "benchmark-reviewer", kind: "human" } as const;

export function createConflictFixtureDatabase() {
  const db = new DatabaseSync(":memory:");
  try {
    writeTransaction(db, () => applySddMigrations(db));
    createLocalProjectAuthority(db).createActor(actor);
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

export function seedConflictCase(db: DatabaseSync, project: string, input: ConflictCase) {
  const authority = createLocalProjectAuthority(db);
  const entities = createKnowledgeEntityStore(db);
  const assertions = createKnowledgeAssertionStore(db);
  const snapshots = createKnowledgeProvenanceStore(db);
  const pin = { id: "evaluation", revision: 1, contentHash: "a".repeat(64) };
  authority.putProject({ id: project, configuration: pin, policy: pin });
  authority.grantRole(actor.id, project, "approver");
  const subject = entities.create(project, {
    id: "subject",
    schemaVersion: 0,
    kind: "module",
    name: "Reachable module",
  });
  const other = entities.create(project, {
    id: "other",
    schemaVersion: 0,
    kind: "module",
    name: "Unrelated module",
  });
  const sourceRevisions: ReturnType<typeof snapshots.addSnapshot>[] = [];
  function source(id: string, origin: Parameters<typeof snapshots.addSnapshot>[1]["origin"], restricted = false) {
    const snapshot = snapshots.addSnapshot(project, {
      schemaVersion: 0,
      ref: {
        id: `${id}-source`,
        revision: 1,
        contentHash: hashJson({ id, origin, restricted }),
      },
      origin,
      locator: `${origin}:fixture/${project}/${id}`,
      upstreamRevision: `${project}-${id}-v1`,
      fetchedAt: asOf,
      permissionScope: restricted ? ["restricted"] : [],
    });
    sourceRevisions.push(snapshot);
    return snapshot;
  }
  function supersede(prior: ReturnType<typeof source>) {
    const replacement = snapshots.addSnapshot(project, {
      ...prior,
      ref: {
        ...prior.ref,
        revision: 2,
        contentHash: hashJson({ prior: prior.ref, revision: 2 }),
      },
      upstreamRevision: `${prior.upstreamRevision}-v2`,
    });
    sourceRevisions.push(replacement);
  }
  const claims = input.claims.map((item) => {
    const snapshot = source(item.id, item.source, item.restricted);
    const record = assertions.saveClaim(project, actor, item.id, {
      schemaVersion: 0,
      subject: item.unrelated ? other.ref : subject.ref,
      truthDomain: item.domain,
      epistemicStatus: item.status ?? "confirmed",
      lifecycle: "active",
      freshness: item.freshness ?? "current",
      scope: item.scope ?? [],
      statement: item.statement,
      comparison:
        item.value === undefined
          ? undefined
          : {
              key: item.key ?? "contract-value",
              basis: item.basis ?? "contract",
              value: item.value,
            },
      provenance: [{ snapshot: snapshot.ref, locator: snapshot.locator }],
    });
    if (item.superseded) supersede(snapshot);
    return record;
  });
  const observations = (input.evidence ?? []).map((item) => {
    const disputed = claims.find(({ ref }) => ref.id === item.claim);
    if (!disputed) throw new Error(`Unknown claim ${item.claim}`);
    const snapshot = source(item.id, "api");
    const record = snapshots.linkEvidence(project, {
      schemaVersion: 0,
      ref: {
        id: item.id,
        revision: 1,
        contentHash: hashJson({
          item,
          claim: disputed.ref,
          source: snapshot.ref,
        }),
      },
      claim: disputed.ref,
      relation: item.relation,
      provenance: { snapshot: snapshot.ref, locator: snapshot.locator },
      observedAt: asOf,
      freshness: item.freshness ?? "current",
    });
    if (item.superseded) supersede(snapshot);
    return record;
  });
  return {
    claims,
    observations,
    sourceRevisions,
    paths: new Map([[subject.ref.id, []]]),
    asOf,
  };
}

function inspectCase(db: DatabaseSync, project: string, input: ConflictCase) {
  const fixture = seedConflictCase(db, project, input);
  const detect = createKnowledgeConflictDetector(db);
  const start = performance.now();
  const findings = detect(project, fixture.paths, fixture.asOf, 100, input.scopes);
  return {
    ...fixture,
    findings,
    elapsedMs: performance.now() - start,
  };
}

export function totals(cases: readonly { tp: number; fp: number; fn: number; tn: number }[]) {
  const sum = cases.reduce(
    (total, item) => ({
      tp: total.tp + item.tp,
      fp: total.fp + item.fp,
      fn: total.fn + item.fn,
      tn: total.tn + item.tn,
    }),
    { tp: 0, fp: 0, fn: 0, tn: 0 },
  );
  return {
    ...sum,
    precision: sum.tp + sum.fp ? sum.tp / (sum.tp + sum.fp) : null,
    recall: sum.tp + sum.fn ? sum.tp / (sum.tp + sum.fn) : null,
  };
}

export function benchmarkConflicts(datasetJson: string, split: z.infer<typeof label>["split"]) {
  const dataset = datasetSchema.parse(JSON.parse(datasetJson));
  if (new Set(dataset.cases.map(({ id }) => id)).size !== dataset.cases.length)
    throw new Error("Duplicate conflict case ID");
  if (dataset.cases.length !== Object.keys(conflictCorpus).length)
    throw new Error("Every conflict fixture requires a golden label");
  const db = createConflictFixtureDatabase();
  try {
    const results = dataset.cases
      .filter((item) => item.split === split)
      .map((item) => {
        const fixture = conflictCorpus[item.id];
        if (!fixture) throw new Error(`Missing conflict fixture ${item.id}`);
        const inspected = inspectCase(db, item.id, fixture);
        const records = [...inspected.claims, ...inspected.observations];
        const expected = item.conflict?.map((id) => {
          const record = records.find(({ ref }) => ref.id === id);
          if (!record) throw new Error(`Missing labeled record ${id}`);
          return record.ref;
        });
        const actual = inspected.findings.map(({ conflict, citations, ref }) => {
          if (!conflict) throw new Error("Detector returned an untyped conflict");
          const category = conflict.kind === "claim_refuted_by_evidence" ? "claim_evidence" : conflict.classification;
          const pair = [
            conflict.claim,
            conflict.kind === "claim_refuted_by_evidence" ? conflict.evidence : conflict.conflictingClaim,
          ];
          return {
            category,
            severity: conflict.severity,
            pair,
            citations,
            ref,
          };
        });
        const pairHash = (refs: typeof expected) => hashJson(refs?.map((ref) => hashJson(ref)).sort() ?? []);
        const matching = expected
          ? actual.filter(
              (finding) =>
                finding.category === item.class &&
                finding.severity === "blocking" &&
                pairHash(finding.pair) === pairHash(expected),
            )
          : [];
        const tp = Math.min(matching.length, 1);
        return {
          id: item.id,
          classification: item.class,
          expectedSeverity: expected ? "blocking" : "none",
          expected: expected ?? null,
          reason: item.reason,
          actual,
          inputs: records,
          tp,
          fp: actual.length - tp,
          fn: expected && !tp ? 1 : 0,
          tn: !expected && !actual.length ? 1 : 0,
          elapsedMs: inspected.elapsedMs,
          scope: fixture.scopes?.length ? "scoped" : "unscoped",
          epistemic: [...new Set(inspected.claims.map(({ epistemicStatus }) => epistemicStatus))],
          freshness: [
            ...new Set(
              fixture.claims
                .map((claim) =>
                  claim.restricted ? "restricted" : claim.superseded ? "superseded" : (claim.freshness ?? "current"),
                )
                .concat(
                  (fixture.evidence ?? []).map((evidence) =>
                    evidence.superseded ? "superseded" : (evidence.freshness ?? "current"),
                  ),
                ),
            ),
          ],
          sources: [
            ...new Set(fixture.claims.map(({ source }) => source).concat(fixture.evidence?.length ? ["api"] : [])),
          ],
        };
      });
    function slices(select: (item: (typeof results)[number]) => readonly string[]) {
      const keys = [...new Set(results.flatMap((item) => [...select(item)]))].sort();
      return Object.fromEntries(keys.map((key) => [key, totals(results.filter((item) => select(item).includes(key)))]));
    }
    return {
      version: dataset.version,
      datasetHash: createHash("sha256").update(datasetJson).digest("hex"),
      corpusHash: hashJson(conflictCorpus),
      ruleHash: hashJson(
        ["knowledge-conflicts.ts", "knowledge-visibility.ts"].map((file) =>
          readFileSync(new URL(`../persistence/${file}`, import.meta.url), "utf8"),
        ),
      ),
      split,
      metrics: totals(results),
      slices: {
        classification: slices((item) => [item.classification]),
        severity: slices((item) => [item.expectedSeverity]),
        scope: slices((item) => [item.scope]),
        epistemic: slices((item) => item.epistemic),
        freshness: slices((item) => item.freshness),
        source: slices((item) => item.sources),
        negativeReason: slices((item) => (item.reason ? [item.reason] : [])),
      },
      results,
    };
  } finally {
    db.close();
  }
}
