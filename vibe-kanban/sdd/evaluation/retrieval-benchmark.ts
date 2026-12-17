import { createHash } from "node:crypto";
import { performance } from "node:perf_hooks";
import { DatabaseSync } from "node:sqlite";
import type { z } from "zod";
import { hashJson } from "../application/content-hash.ts";
import type { revisionRef } from "../contracts/v0.ts";
import type { knowledgeRetrievalResult } from "../contracts/knowledge.ts";
import { createKnowledgeAssertionStore } from "../persistence/knowledge-assertions.ts";
import { createKnowledgeEntityStore } from "../persistence/knowledge-entities.ts";
import { createKnowledgeProvenanceStore } from "../persistence/knowledge-provenance.ts";
import { createKnowledgeRetrieval } from "../persistence/knowledge-retrieval.ts";
import { createLocalProjectAuthority } from "../persistence/local-project-authority.ts";
import { applySddMigrations } from "../persistence/migrations.ts";
import { writeTransaction } from "../persistence/transaction.ts";
import { retrievalCorpus, type Observation } from "./corpus.ts";
import { datasetSchema } from "./score.ts";

type RecordMatch = z.output<typeof knowledgeRetrievalResult>["matches"][number];
const reviewer = { id: "benchmark-reviewer", kind: "human" } as const;
const observedAt = "2026-01-01T00:00:00Z";
const topK = 5;
const samples = 15;
const predicates = ["constrained_by", "depends_on", "touches", "relates_to"] as const;

function createFixtureRepository(db: DatabaseSync) {
  const authority = createLocalProjectAuthority(db);
  const entities = createKnowledgeEntityStore(db);
  const snapshots = createKnowledgeProvenanceStore(db);
  const assertions = createKnowledgeAssertionStore(db);
  authority.createActor(reviewer);
  const pin = { id: "evaluation", revision: 1, contentHash: "a".repeat(64) };
  const common = {
    schemaVersion: 0,
    lifecycle: "active",
    epistemicStatus: "confirmed",
    freshness: "current",
    scope: [],
  } as const;

  function seed(project: string, observations: readonly Observation[], distractors: readonly Observation[]) {
    authority.putProject({ id: project, policy: pin, configuration: pin });
    authority.grantRole(reviewer.id, project, "approver");
    const refs = new Map<string, z.output<typeof revisionRef>>();
    const work = entities.create(project, {
      schemaVersion: 0,
      id: "work-item",
      kind: "work_item",
      name: "Evaluation work item",
    });
    refs.set(work.ref.id, work.ref);
    const snapshot = (id: string, source: string, upstream: string, revision = 1, permissionScope: string[] = []) =>
      snapshots.addSnapshot(project, {
        schemaVersion: 0,
        ref: {
          id,
          revision,
          contentHash: hashJson({ source, upstream, permissionScope }),
        },
        origin: source.startsWith("repo:") ? "repository" : "document",
        locator: source,
        upstreamRevision: upstream,
        permissionScope,
        fetchedAt: observedAt,
      });
    const sources = new Map(
      observations.map((item) => [item.id, snapshot(`${item.id}-source`, item.source, item.upstream)]),
    );
    for (const item of observations) {
      const source = sources.get(item.id)!;
      const entity = entities.create(project, {
        schemaVersion: 0,
        id: item.id,
        kind: item.kind,
        name: item.id.replaceAll("-", " "),
        description: item.statement,
        sources: [source.ref],
      });
      refs.set(item.id, entity.ref);
    }
    for (const item of observations) {
      const source = sources.get(item.id)!;
      const subjects = ["work-item", ...(item.via ?? [])];
      for (const module of item.via ?? []) {
        if (refs.has(module)) continue;
        const entity = entities.create(project, {
          schemaVersion: 0,
          id: module,
          kind: "module",
          name: module.replaceAll("-", " "),
        });
        refs.set(module, entity.ref);
      }
      const lineage = [...subjects, item.id];
      for (let index = 1; index < lineage.length; index++) {
        const [from, to] = lineage.slice(index - 1, index + 1);
        const edgeId = `link:${from}:${to}`;
        if (refs.has(edgeId)) continue;
        const isLeaf = index === lineage.length - 1;
        const predicate =
          isLeaf && item.kind === "invariant"
            ? "constrained_by"
            : index === 1 && (!isLeaf || item.kind === "module")
              ? "touches"
              : isLeaf
                ? "relates_to"
                : "depends_on";
        const proof = isLeaf ? source : snapshot(`${to}-graph-source`, `repo:modules/${to}.ts`, "fixture");
        const relationship = assertions.saveRelationship(project, reviewer, edgeId, {
          ...common,
          truthDomain: item.kind === "invariant" && isLeaf ? "intent" : "implementation",
          subject: refs.get(from)!,
          object: refs.get(to)!,
          scope: [],
          predicate,
          origin: "explicit",
          provenance: [{ snapshot: proof.ref, locator: proof.locator }],
        });
        refs.set(edgeId, relationship.ref);
      }
      if (item.refutation) {
        const disputed = assertions.saveClaim(project, reviewer, `${item.id}-claim`, {
          ...common,
          truthDomain: "intent",
          subject: refs.get(item.id)!,
          statement: item.statement,
          scope: [],
          provenance: [{ snapshot: source.ref, locator: item.source }],
        });
        const observed = snapshot(`${item.id}-refutation-source`, `test:${item.id}`, "fixture-review");
        snapshots.linkEvidence(project, {
          schemaVersion: 0,
          ref: {
            id: `${item.id}-refutation`,
            revision: 1,
            contentHash: hashJson(item.refutation),
          },
          claim: disputed.ref,
          relation: "refutes",
          provenance: { snapshot: observed.ref, locator: item.refutation },
          observedAt,
          freshness: "current",
        });
      }
    }
    // Model supersession independently of the oracle. The entity and its edge keep their old pins.
    for (const item of observations) {
      if (item.supersededBy) snapshot(`${item.id}-source`, item.source, item.supersededBy, 2);
    }
    // A project's lexical index also holds unrelated catalog material from this split.
    // Those documents have their own identities and no relationship to the Work Item.
    for (const item of distractors) {
      entities.create(project, {
        id: `catalog-${item.id}`,
        schemaVersion: 0,
        kind: "source_artifact",
        name: item.id.replaceAll("-", " "),
        description: item.statement,
      });
    }
    const restricted = snapshot("restricted-source", "repo:restricted/boundaryprobe.ts", "fixture", 1, ["sealed"]);
    entities.create(project, {
      schemaVersion: 0,
      id: "private-scope-probe",
      kind: "module",
      name: "Boundaryprobe restricted",
      sources: [restricted.ref],
    });
    entities.create(project, {
      schemaVersion: 0,
      id: "public-scope-probe",
      kind: "module",
      name: "Boundaryprobe public",
    });
  }

  authority.putProject({
    id: "foreign-fixture",
    policy: pin,
    configuration: pin,
  });
  entities.create("foreign-fixture", {
    schemaVersion: 0,
    id: "foreign-scope-probe",
    kind: "module",
    name: "Boundaryprobe public",
  });

  return { seed, snapshots, assertions };
}

function references(match: RecordMatch) {
  const record = match.record;
  switch (record.type) {
    case "entity":
      return record.entity.sources ?? [];
    case "claim":
      return [
        ...record.claim.provenance.map(({ snapshot }) => snapshot),
        ...record.evidence.map(({ provenance }) => provenance.snapshot),
      ];
    case "source":
      return [record.source.ref];
    case "evidence":
      return [record.evidence.provenance.snapshot];
  }
}

function entityMatches(matches: RecordMatch[]) {
  return new Map(
    matches.flatMap((match) => (match.record.type === "entity" ? [[match.record.entity.ref.id, match] as const] : [])),
  );
}

function divide(hits: number, total: number) {
  return total ? hits / total : null;
}

function p95(timings: number[]) {
  timings.sort((a, b) => a - b);
  return Number(timings[Math.ceil(timings.length * 0.95) - 1].toFixed(3));
}

export function loadRetrievalSplit(datasetJson: string, split: "development" | "evaluation") {
  const dataset = datasetSchema.parse(JSON.parse(datasetJson));
  const scenarios = dataset.cases.filter((entry) => entry.split === split);
  if (!scenarios.length) throw new Error(`Dataset has no ${split} scenarios`);
  return {
    version: dataset.version,
    scenarios,
    datasetHash: createHash("sha256").update(datasetJson).digest("hex"),
    corpusHash: createHash("sha256")
      .update(JSON.stringify(scenarios.map(({ id }) => [id, retrievalCorpus[id]])))
      .digest("hex"),
  };
}

export function benchmarkRetrieval(datasetJson: string, split: "development" | "evaluation") {
  const { version, scenarios, datasetHash, corpusHash } = loadRetrievalSplit(datasetJson, split);
  const db = new DatabaseSync(":memory:");
  try {
    writeTransaction(db, () => applySddMigrations(db));
    const fixtures = createFixtureRepository(db);
    for (const { id, facts } of scenarios) {
      const corpus = retrievalCorpus[id];
      if (!Array.isArray(corpus)) throw new Error(`No independent retrieval corpus for ${id}`);
      const observations = new Map(corpus.map((item) => [item.id, item]));
      if (observations.size !== corpus.length) {
        throw new Error(`Duplicate observation ID in ${id}`);
      }
      for (const fact of facts) {
        const observation = observations.get(fact.id);
        if (observation?.source !== fact.source || observation.upstream !== fact.revision) {
          throw new Error(`Unreachable oracle citation for ${id}/${fact.id}`);
        }
      }
      const distractors = scenarios
        .filter((other) => other.id !== id)
        .flatMap((other) => retrievalCorpus[other.id] ?? []);
      fixtures.seed(id, corpus, distractors);
    }
    const retrieve = createKnowledgeRetrieval(db);
    const queryPlan = retrieve.explain(scenarios[0].id, {
      query: scenarios[0].request,
      matchMode: "any",
      limit: topK,
      graph: {
        start: "work-item",
        predicates: [...predicates],
        depth: 4,
        limit: 64,
      },
    });
    const times = { lexical: [] as number[], hybrid: [] as number[] };
    const results = scenarios.map((scenario) => {
      const project = scenario.id;
      const input = {
        query: scenario.request,
        matchMode: "any",
        limit: topK,
      } as const;
      const graph = {
        start: "work-item",
        predicates: [...predicates],
        depth: 4,
        limit: 64,
      };
      const lexical = retrieve(project, input);
      const hybrid = retrieve(project, { ...input, graph });
      for (let repeat = 0; repeat < samples; repeat++) {
        let start = performance.now();
        retrieve(project, input);
        times.lexical.push(performance.now() - start);
        start = performance.now();
        retrieve(project, { ...input, graph });
        times.hybrid.push(performance.now() - start);
      }
      const seenLexical = entityMatches(lexical.matches);
      const seenHybrid = entityMatches(hybrid.matches);
      const active = scenario.facts.filter(({ freshness }) => freshness === "current");
      const mandatory = active.filter(({ group }) => group === "mandatory");
      const historical = scenario.facts.filter(({ freshness }) => freshness === "stale");
      const hits = active.filter(({ id }) => seenHybrid.has(id));
      const edges = new Map(hybrid.graph?.matches.map(({ relationship }) => [relationship.ref.id, relationship]));
      const conflictSubjects = new Set(
        (hybrid.blockingConflicts ?? []).flatMap(({ conflict }) => {
          if (!conflict) return [];
          const disputed = fixtures.assertions.getRevision(project, conflict.claim);
          return disputed ? [disputed.subject.id] : [];
        }),
      );
      const expectedConflicts = active.filter(({ group }) => group === "conflict");
      const probeMatches = retrieve(project, {
        query: "boundaryprobe",
      }).matches;
      const probe = entityMatches(probeMatches);
      return {
        id: project,
        expected: active.length,
        lexicalReturned: seenLexical.size,
        hybridReturned: seenHybrid.size,
        lexicalHits: active.filter(({ id }) => seenLexical.has(id)).length,
        hybridHits: hits.length,
        mandatory: mandatory.length,
        mandatoryHits: mandatory.filter(({ id }) => seenHybrid.get(id)?.related?.required).length,
        correctlyCited: hits.filter((fact) =>
          references(seenHybrid.get(fact.id)!).some((ref) => {
            const resolved = fixtures.snapshots.getSnapshot(project, ref);
            return resolved?.locator === fact.source && resolved.upstreamRevision === fact.revision;
          }),
        ).length,
        correctPaths: hits.filter((fact) => {
          const path = seenHybrid.get(fact.id)?.related?.path;
          return (
            hashJson(["work-item", ...(path?.map(({ id }) => edges.get(id)?.object.id ?? "") ?? [])]) ===
            hashJson(fact.path)
          );
        }).length,
        historical: historical.length,
        excludedHistorical: historical.filter(
          ({ id }) =>
            !seenHybrid.has(id) && retrieve(project, { query: id, recordType: "entity" }).matches.length === 0,
        ).length,
        expectedConflicts: expectedConflicts.length,
        detectedConflicts: expectedConflicts.filter(({ id }) => conflictSubjects.has(id)).length,
        falseBlocking: [...conflictSubjects].filter((id) => !expectedConflicts.some((fact) => fact.id === id)).length,
        scopeChecksPassed:
          probe.has("public-scope-probe") &&
          !probe.has("private-scope-probe") &&
          !probe.has("foreign-scope-probe") &&
          !probeMatches.some((match) => references(match).some(({ id }) => id === "restricted-source")),
      };
    });
    const total = (field: Exclude<keyof (typeof results)[number], "id" | "scopeChecksPassed">) =>
      results.reduce((sum, result) => sum + result[field], 0);
    return {
      version,
      datasetHash,
      corpusHash,
      split,
      topK,
      samplesPerScenario: samples,
      nodeVersion: process.version,
      sqliteVersion: db.prepare("SELECT sqlite_version() AS version").get()?.version,
      lexicalRecall: divide(total("lexicalHits"), total("expected")),
      hybridRecall: divide(total("hybridHits"), total("expected")),
      lexicalPrecision: divide(total("lexicalHits"), total("lexicalReturned")),
      hybridPrecision: divide(total("hybridHits"), total("hybridReturned")),
      mandatoryRecall: divide(total("mandatoryHits"), total("mandatory")),
      citationCorrectness: divide(total("correctlyCited"), total("hybridHits")),
      provenanceCoverage: divide(total("correctlyCited"), total("expected")),
      pathCorrectness: divide(total("correctPaths"), total("hybridHits")),
      historicalExclusion: divide(total("excludedHistorical"), total("historical")),
      conflictRecall: divide(total("detectedConflicts"), total("expectedConflicts")),
      falseBlocking: total("falseBlocking"),
      scopeChecksPassed: results.every((result) => result.scopeChecksPassed),
      queryPlan,
      p95Milliseconds: {
        lexical: p95(times.lexical),
        hybrid: p95(times.hybrid),
      },
      results,
    };
  } finally {
    db.close();
  }
}
