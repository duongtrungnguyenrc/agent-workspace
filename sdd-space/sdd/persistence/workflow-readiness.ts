import { createKnowledgeProvenanceStore } from "./knowledge-provenance.ts";
import { conflictFeedbackRecord, type workflowConflictResolution } from "../contracts/workflow-runtime.ts";
import { createKnowledgeAssertionStore } from "./knowledge-assertions.ts";
import { createContextDiscovery } from "./context-discovery.ts";
import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { z } from "zod";
import { hashJson } from "../application/content-hash.ts";
import { agentTicket, contextBundle, executableTicket, revisionRef } from "../contracts/v0.ts";
import { createKnowledgeEntityStore } from "./knowledge-entities.ts";
import { createProjectConfigStore } from "./project-config.ts";
import { createContextReplay } from "./context-replay.ts";
import { redactSensitiveValue } from "../../server/security/redaction.ts";
import { conflictRuleVersion } from "./knowledge-conflicts.ts";

type Ref = z.infer<typeof revisionRef>;
type Bundle = z.infer<typeof contextBundle>;
type RunPins = {
  id: string;
  projectId: string;
  ordinal: number;
  configuration: Ref;
  policy: Ref;
  workItem: Ref;
};

function same(first: Ref | undefined, second: Ref) {
  return first?.id === second.id && first.revision === second.revision && first.contentHash === second.contentHash;
}

// All writes are part of the caller's workflow transaction.
export function createWorkflowReadiness(db: DatabaseSync) {
  const configurations = createProjectConfigStore(db);
  const discovery = createContextDiscovery(db);
  const replay = createContextReplay(db);
  const claims = createKnowledgeAssertionStore(db);
  const provenance = createKnowledgeProvenanceStore(db);
  const entities = createKnowledgeEntityStore(db);
  const assertion = db.prepare(`
    SELECT revision, content_hash, document, kind FROM sdd_knowledge_assertions
    WHERE project_id = ? AND assertion_id = ?
    ORDER BY revision DESC LIMIT 1
  `);
  const open = db.prepare(`
    INSERT INTO sdd_workflow_context_sessions (id, run_id, ordinal, bundle, started_at)
    VALUES (?, ?, ?, ?, ?)
  `);
  const current = db.prepare(`
    SELECT id, bundle FROM sdd_workflow_context_sessions
    WHERE run_id = ? AND ordinal < ? ORDER BY ordinal DESC LIMIT 1
  `);
  const archived = db.prepare(`
    SELECT bundle, started_at FROM sdd_workflow_context_sessions
    WHERE run_id = ? AND bundle ->> '$.ref.id' = ?
      AND bundle ->> '$.ref.revision' = ? AND bundle ->> '$.ref.contentHash' = ?
  `);
  const approval = db.prepare(`
    SELECT e.document, v.document AS draft
    FROM sdd_executable_tickets e
    JOIN sdd_agent_ticket_reviews v ON v.project_id = e.project_id AND v.ticket_id = e.ticket_id
      AND v.revision = e.revision AND v.content_hash = e.content_hash
    WHERE e.project_id = ? AND e.id = ? AND v.revision = (
      SELECT MAX(latest.revision) FROM sdd_agent_ticket_reviews latest
      WHERE latest.project_id = e.project_id AND latest.ticket_id = e.ticket_id
    )
  `);
  const authorize = db.prepare(`
    INSERT INTO sdd_workflow_effect_approvals
      (run_id, ordinal, session_id, executable_id, executable_ref)
    VALUES (?, ?, ?, ?, ?)
  `);
  const previousGate = db.prepare(`
    SELECT a.session_id, a.executable_ref
    FROM sdd_workflow_steps s
    LEFT JOIN sdd_workflow_effect_approvals a ON a.run_id = s.run_id AND a.ordinal = s.ordinal
    WHERE s.run_id = ? AND s.step_id = ? AND s.ordinal < ? ORDER BY s.ordinal DESC LIMIT 1
  `);

  function fresh(project: string, ref: Ref, relationshipOnly = false) {
    const row = assertion.get(project, ref.id);
    if (!row) return !relationshipOnly && same(entities.get(project, ref.id)?.ref, ref);
    if (
      (relationshipOnly && row.kind !== "relationship") ||
      row.revision !== ref.revision ||
      row.content_hash !== ref.contentHash
    )
      return false;
    const document = JSON.parse(String(row.document));
    return (
      document.freshness === "current" &&
      document.lifecycle === "active" &&
      ["confirmed", "derived"].includes(document.epistemicStatus)
    );
  }

  function contextIsReady(run: RunPins, bundle: Bundle) {
    if (!same(bundle.configuration, run.configuration)) return false;
    if (
      !same(bundle.workItem, run.workItem) ||
      bundle.missing.length ||
      bundle.potentialConflicts.length ||
      !same(entities.get(run.projectId, run.workItem.id)?.ref, run.workItem) ||
      !same(configurations.getActive(run.projectId)?.ref, run.configuration)
    )
      return false;
    const { ref: _ref, reanalysisInputs: _reanalysis, ...pinned } = bundle;
    const current = discovery.inSnapshot(run.projectId, run.workItem, run.configuration);
    if (hashJson(pinned) !== hashJson(current)) return false;
    return [...bundle.mandatory, ...bundle.relevant].every(
      (entry) =>
        fresh(run.projectId, entry.ref) &&
        entry.relationshipPath.every((ref) => fresh(run.projectId, ref, true)) &&
        entry.citations.every(({ snapshot }) => provenance.isCurrentVisible(run.projectId, snapshot)),
    );
  }

  function contextBefore(run: RunPins) {
    const row = current.get(run.id, run.ordinal);
    return (
      row && {
        sessionId: String(row.id),
        bundle: contextBundle.parse(JSON.parse(String(row.bundle))),
      }
    );
  }

  function currentSession(run: RunPins) {
    const context = contextBefore(run);
    if (!context) return undefined;
    const { bundle, sessionId } = context;
    return contextIsReady(run, bundle) ? { sessionId, bundle: bundle.ref, captured: bundle } : undefined;
  }

  function gitBaselines(run: RunPins, bundle: Bundle) {
    const item = entities.getRevision(run.projectId, bundle.workItem);
    const citations = [
      ...(item?.sources ?? []),
      ...[...bundle.mandatory, ...bundle.relevant].flatMap(({ citations }) =>
        citations.map(({ snapshot }) => snapshot),
      ),
    ];
    const baselines = new Map<string, string>();
    const checked = new Set<string>();
    for (const ref of citations) {
      const key = hashJson(ref);
      if (checked.has(key)) continue;
      checked.add(key);
      const snapshot = provenance.getSnapshot(run.projectId, ref);
      if (snapshot?.provider !== "git-local" || snapshot.origin !== "repository") continue;
      const match = /^git:([A-Za-z0-9][A-Za-z0-9._:-]*)@([0-9a-f]{40}|[0-9a-f]{64})$/.exec(snapshot.locator);
      if (!match || snapshot.upstreamRevision !== match[2]) return undefined;
      const [, repository, commit] = match;
      const prior = baselines.get(repository);
      if (prior && prior !== commit) return undefined;
      baselines.set(repository, commit);
    }
    return baselines;
  }

  function approvedExecution(run: RunPins, ref: Ref) {
    const row = approval.get(run.projectId, ref.id);
    if (!row) return undefined;
    const executable = executableTicket.parse(JSON.parse(String(row.document)));
    const { artifact } = JSON.parse(String(row.draft));
    const draft = agentTicket.parse(artifact);
    if (
      !same(executable.ref, ref) ||
      !same(draft.workItem, run.workItem) ||
      !same(executable.configuration, run.configuration) ||
      !same(executable.policy, run.policy) ||
      draft.citations.some(({ snapshot }) => !provenance.isCurrentVisible(run.projectId, snapshot))
    )
      return undefined;
    return executable.ref;
  }

  function inspectContext(run: RunPins) {
    const bundle = contextBefore({
      ...run,
      ordinal: run.ordinal + 1,
    })?.bundle;
    return bundle &&
      [
        ...bundle.mandatory,
        ...bundle.relevant,
        ...bundle.historical,
        ...(bundle.suggestions ?? []),
        ...bundle.potentialConflicts,
      ].every((entry) => entry.citations.every(({ snapshot }) => provenance.isCurrentVisible(run.projectId, snapshot)))
      ? bundle
      : undefined;
  }

  function historicalContext(run: RunPins, ref: Ref) {
    const row = archived.get(run.id, ref.id, ref.revision, ref.contentHash);
    if (!row) return undefined;
    const bundle = contextBundle.parse(JSON.parse(String(row.bundle)));
    const { ref: pinned, ...body } = bundle;
    const { contentHash, ...identity } = pinned;
    if (
      contentHash !== hashJson({ ...body, ref: identity }) ||
      !same(bundle.configuration, run.configuration) ||
      !same(bundle.workItem, run.workItem)
    )
      return undefined;

    const sources = new Map<string, Ref>();
    function includeSource(source: Ref) {
      if (!provenance.isPublicHistory(run.projectId, source)) return false;
      sources.set(hashJson(source), source);
      return true;
    }
    function entityIsVisible(entityRef: Ref) {
      const entity = entities.getRevision(run.projectId, entityRef);
      return !!entity && (entity.sources ?? []).every(includeSource);
    }
    function assertionIsVisible(assertionRef: Ref) {
      const assertion = claims.getRevision(run.projectId, assertionRef);
      const latest = claims.getCurrent(run.projectId, assertionRef.id);
      return (
        !!assertion &&
        !assertion.scope.length &&
        !!latest &&
        !latest.scope.length &&
        latest.freshness !== "restricted" &&
        entityIsVisible(assertion.subject) &&
        (!("object" in assertion) || entityIsVisible(assertion.object)) &&
        assertion.provenance.every(({ snapshot }) => includeSource(snapshot))
      );
    }

    if (
      !entityIsVisible(bundle.workItem) ||
      !(bundle.invariantMatrix ?? []).every(({ knowledge }) => !knowledge || entityIsVisible(knowledge))
    )
      return undefined;
    const entries: Bundle["potentialConflicts"] = [
      ...bundle.mandatory,
      ...bundle.relevant,
      ...bundle.historical,
      ...(bundle.suggestions ?? []),
      ...bundle.potentialConflicts,
    ];
    for (const entry of entries) {
      if (
        !entry.citations.every(
          ({ snapshot, locator }) => redactSensitiveValue(locator) === locator && includeSource(snapshot),
        ) ||
        !entry.relationshipPath.every(assertionIsVisible)
      )
        return undefined;
      const { conflict } = entry;
      if (!conflict) {
        if (!assertionIsVisible(entry.ref)) return undefined;
        continue;
      }
      if (!assertionIsVisible(conflict.claim)) return undefined;
      if (conflict.kind === "incompatible_claim_values") {
        if (!assertionIsVisible(conflict.conflictingClaim)) return undefined;
      } else {
        const evidence = provenance.getEvidence(run.projectId, conflict.evidence);
        if (!evidence || !same(evidence.claim, conflict.claim) || !includeSource(evidence.provenance.snapshot))
          return undefined;
      }
    }
    const capturedSources = [...sources.values()];
    return {
      capturedAt: String(row.started_at),
      context: bundle,
      sources: capturedSources,
      staleSources: capturedSources.filter((source) => !provenance.isCurrentVisible(run.projectId, source)),
      reanalysis: replay.reanalyze(run.projectId, run.configuration, bundle),
    };
  }

  function reviewedConflict(run: RunPins, ref: Ref, reviewedContext?: Ref) {
    const stored = contextBefore(run)?.bundle;
    const original = stored?.potentialConflicts.find((item) => same(item.ref, ref));
    if (
      !stored ||
      (reviewedContext && !same(stored.ref, reviewedContext)) ||
      !same(configurations.getActive(run.projectId)?.ref, run.configuration) ||
      !same(entities.get(run.projectId, run.workItem.id)?.ref, run.workItem)
    )
      throw new Error("Workflow conflict has changed");
    const latest = discovery.inSnapshot(run.projectId, run.workItem, run.configuration);
    const conflict = latest.potentialConflicts.find((item) => same(item.ref, ref));
    if (!original?.conflict || !conflict?.conflict || hashJson(original) !== hashJson(conflict))
      throw new Error("Workflow conflict has changed");
    const dispute = conflict.conflict;
    const audit = {
      context: stored.ref,
      conflict: conflict.ref,
      configuration: run.configuration,
      ruleVersion: conflictRuleVersion,
      classification: dispute.kind === "incompatible_claim_values" ? dispute.classification : "claim_evidence",
      severity: dispute.severity,
      claim: dispute.claim,
      ...(dispute.kind === "incompatible_claim_values"
        ? { conflictingClaim: dispute.conflictingClaim }
        : { evidence: dispute.evidence }),
      sources: conflict.citations.map(({ snapshot }) => snapshot),
    };
    return { conflict, dispute, audit };
  }

  function advisoryReview(run: RunPins) {
    const config = configurations.getActive(run.projectId);
    if (!config?.manifest.conflictSensitivity || !same(config.ref, run.configuration) || !inspectContext(run))
      return undefined;
    return {
      sensitivity: config.manifest.conflictSensitivity,
      candidates: discovery.advisoryCandidates(run.projectId, run.workItem, run.configuration),
    };
  }

  function reviewFeedback(run: RunPins, ref: Ref, reviewedContext: Ref) {
    const stored = contextBefore(run)?.bundle;
    if (!stored || !same(stored.ref, reviewedContext)) throw new Error("Workflow conflict has changed");
    if (stored.potentialConflicts.some((entry) => same(entry.ref, ref)))
      return reviewedConflict(run, ref, reviewedContext).audit;
    const candidate = advisoryReview(run)?.candidates.find((entry) => same(entry.ref, ref));
    if (!candidate) throw new Error("Workflow conflict has changed");
    return {
      context: stored.ref,
      conflict: candidate.ref,
      configuration: run.configuration,
      ruleVersion: candidate.ruleVersion,
      classification: candidate.classification,
      severity: "advisory" as const,
      claim: candidate.claim,
      ...(candidate.kind === "incompatible_claim_values"
        ? { conflictingClaim: candidate.conflictingClaim }
        : { evidence: candidate.evidence }),
      sources: candidate.citations.map(({ snapshot }) => snapshot),
      ranking: {
        sensitivity: candidate.sensitivity,
        rankScore: candidate.rankScore,
        scope: candidate.scope,
        subject: candidate.subject,
        relationshipPath: candidate.relationshipPath,
      },
    };
  }

  return {
    inspectContext,
    historicalContext,
    advisoryReview,
    reviewFeedback,
    resolveConflict(run: RunPins, actorId: string, resolution: z.output<typeof workflowConflictResolution>) {
      const { conflict, dispute, audit } = reviewedConflict(run, resolution.conflict);
      const target = resolution.reviewedClaim ?? dispute.claim;
      const targetIsFirst = same(target, dispute.claim);
      const targetIsAlternative =
        dispute.kind === "incompatible_claim_values" && same(target, dispute.conflictingClaim);
      if (!targetIsFirst && !targetIsAlternative)
        throw new Error("The revised claim must reconcile the reviewed values");
      let comparison;
      const prior = claims.getRevision(run.projectId, target);
      if (!prior || "predicate" in prior || resolution.statement === prior.statement)
        throw new Error("Conflict resolution requires a revised claim");
      if (dispute.kind === "incompatible_claim_values") {
        const expected = targetIsFirst ? dispute.conflictingValue : dispute.value;
        if (!prior.comparison || resolution.value !== expected)
          throw new Error("The revised claim must reconcile the reviewed values");
        comparison = { ...prior.comparison, value: expected };
      } else if (resolution.value !== undefined) {
        throw new Error("The revised claim must reconcile the reviewed values");
      }
      const { ref, supersedes: _older, ...fields } = prior;
      const revised = claims.saveClaimInSnapshot(
        run.projectId,
        { id: actorId, kind: "human" },
        ref.id,
        {
          ...fields,
          ...(comparison && { comparison }),
          epistemicStatus: "confirmed",
          statement: resolution.statement,
          resolutionRationale: resolution.rationale,
          provenance: conflict.citations,
        },
        ref,
      );
      return {
        conflict: conflict.ref,
        priorClaim: ref,
        revisedClaim: revised.ref,
        conflictFeedback: conflictFeedbackRecord.parse({
          ...audit,
          disposition: "resolve",
          rationale: resolution.rationale,
        }),
      };
    },
    open(run: RunPins, input: Omit<Bundle, "ref">, now: string) {
      if (!same(input.workItem, run.workItem)) throw new Error("Context does not belong to this Work Item revision");
      const asOf = new Date().toISOString();
      const expected = discovery.inSnapshot(run.projectId, run.workItem, run.configuration, asOf);
      if (hashJson(expected) !== hashJson(input))
        throw new Error("Discovery output does not match the current server Context Bundle");
      const identity = { id: randomUUID(), revision: 1 };
      const captured = {
        ...expected,
        reanalysisInputs: replay.capture(run.projectId, asOf),
      };
      const bundle = contextBundle.parse({
        ...captured,
        ref: {
          ...identity,
          contentHash: hashJson({ ...captured, ref: identity }),
        },
      });
      open.run(randomUUID(), run.id, run.ordinal, JSON.stringify(bundle), now);
      return {
        bundle: bundle.ref,
        ready: contextIsReady(run, bundle),
        conflicted: bundle.potentialConflicts.length > 0,
      };
    },
    acceptsReviewPin(run: RunPins, expected: Ref, requireReady: boolean) {
      const stored = requireReady ? currentSession(run)?.bundle : inspectContext(run)?.ref;
      return same(stored, expected);
    },
    isReady(run: RunPins) {
      return !!currentSession(run);
    },
    verification(run: RunPins, sessionId: string, executable: Ref) {
      const context = contextBefore(run);
      if (
        !context ||
        context.sessionId !== sessionId ||
        !contextIsReady(run, context.bundle) ||
        !approvedExecution(run, executable)
      )
        return undefined;
      return context.bundle;
    },
    approve(run: RunPins, ref: Ref) {
      const context = currentSession(run);
      const executable = approvedExecution(run, ref);
      if (!context || !executable)
        throw new Error("An active Context Session and exact approved ExecutableTicket are required");
      authorize.run(run.id, run.ordinal, context.sessionId, executable.id, JSON.stringify(executable));
    },
    effect(run: RunPins, gate: string) {
      const context = currentSession(run);
      if (!context) return undefined;
      const approved = previousGate.get(run.id, gate, run.ordinal);
      if (approved?.session_id !== context.sessionId) return undefined;
      const reference = revisionRef.parse(JSON.parse(String(approved.executable_ref)));
      const executable = approvedExecution(run, reference);
      return (
        executable && {
          sessionId: context.sessionId,
          bundle: context.bundle,
          executable,
          gitBaselines: gitBaselines(run, context.captured),
        }
      );
    },
  };
}
