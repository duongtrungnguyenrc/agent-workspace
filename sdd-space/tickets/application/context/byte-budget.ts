import type { collectFeatureKnowledge } from "./feature-knowledge.ts";
export const DEFAULT_BRIEF_MAX_BYTES = 24 * 1024;
export const MIN_BRIEF_MAX_BYTES = 4 * 1024;
export const MAX_BRIEF_MAX_BYTES = 64 * 1024;

export interface OmittedContextItem {
  layer: "L1" | "L2" | "L3" | "L4";
  kind: string;
  id: string | number;
  reason: "budget" | "l1_compacted";
  next_call: string;
}

export interface BriefManifest {
  max_bytes: number;
  used_bytes: number;
  truncated: boolean;
  l1_compacted: boolean;
  omitted: OmittedContextItem[];
  next_calls: string[];
}

export function utf8Bytes(value: unknown): number {
  return Buffer.byteLength(JSON.stringify(value), "utf8");
}

export function clampText(value: string | null | undefined, maxChars: number): string {
  const text = String(value ?? "").trim();
  if (text.length <= maxChars) return text;
  if (maxChars <= 1) return text.slice(0, maxChars);
  return `${text.slice(0, maxChars - 1).trimEnd()}…`;
}

export function normalizeBriefBudget(maxBytes?: number): number {
  if (maxBytes === undefined || !Number.isFinite(maxBytes)) return DEFAULT_BRIEF_MAX_BYTES;
  return Math.max(MIN_BRIEF_MAX_BYTES, Math.min(MAX_BRIEF_MAX_BYTES, Math.floor(maxBytes)));
}

export interface BudgetedBriefInput<TGates, TTask, TBranch, TKnowledge> {
  ticketId: number;
  maxBytes?: number;
  gates: TGates & {
    pending_feedback: Array<{ event_id: number; type: string; actor: string; text: string; created_at: string }>;
    unanswered_questions: Array<{ category: string; index: number; text: string }>;
    workflow_reason: string;
  };
  currentTask: TTask & {
    specification: string;
    execution_plan: string;
    plan_steps: Array<unknown>;
    plan_history_deltas: Array<{ version: number; [key: string]: unknown }>;
    commits: Array<{ commit_hash: string; [key: string]: unknown }>;
  };
  branchContext: TBranch & {
    feature_knowledge?: ReturnType<typeof collectFeatureKnowledge>;
    ancestors: Array<{ id: number; [key: string]: unknown }>;
    siblings: Array<{ id: number; [key: string]: unknown }>;
    children: Array<{ id: number; [key: string]: unknown }>;
    source_evidence: Array<{ url: string; [key: string]: unknown }>;
  };
  knowledge: TKnowledge & {
    confirmed: Array<{ ref: { id: string }; [key: string]: unknown }>;
    stale_warnings: Array<{ ref: { id: string }; [key: string]: unknown }>;
    inferred: Array<{ ref: { id: string }; [key: string]: unknown }>;
    candidate_links: Array<{ entity_id: string; [key: string]: unknown }>;
  };
}

export function assembleBudgetedBrief<TGates, TTask, TBranch, TKnowledge>(
  input: BudgetedBriefInput<TGates, TTask, TBranch, TKnowledge>,
) {
  const maxBytes = normalizeBriefBudget(input.maxBytes);
  const omitted: OmittedContextItem[] = [];
  const nextCalls = new Set<string>();
  let l1Compacted = false;

  const omit = (item: OmittedContextItem) => {
    // Keep the manifest bounded when an entire feature or graph exceeds the budget.
    if (omitted.length < 8) omitted.push(item);
    if (nextCalls.size < 4) nextCalls.add(item.next_call);
  };

  // Layer 1: Gates & Alerts (bounded excerpts first, compact further if L1 alone exceeds maxBytes).
  const gates = {
    ...input.gates,
    workflow_reason: clampText(input.gates.workflow_reason, 280),
    pending_feedback: input.gates.pending_feedback.map((item) => ({
      ...item,
      text: clampText(item.text, 280),
    })),
    unanswered_questions: input.gates.unanswered_questions.map((item) => ({
      ...item,
      text: clampText(item.text, 280),
    })),
  };

  const currentTask = {
    ...input.currentTask,
    specification: "",
    execution_plan: "",
    plan_steps: [] as Array<unknown>,
    plan_history_deltas: [] as Array<{ version: number; [key: string]: unknown }>,
    commits: [] as Array<{ commit_hash: string; [key: string]: unknown }>,
  };
  const branchContext = {
    ...input.branchContext,
    feature_knowledge: {
      feature_ticket_id: input.branchContext.feature_knowledge?.feature_ticket_id ?? null,
      unresolved_contradiction_count: input.branchContext.feature_knowledge?.unresolved_contradiction_count ?? 0,
      revisions: [] as ReturnType<typeof collectFeatureKnowledge>["revisions"],
      links: [] as ReturnType<typeof collectFeatureKnowledge>["links"],
      contradictions: [] as ReturnType<typeof collectFeatureKnowledge>["contradictions"],
      feedback: [] as ReturnType<typeof collectFeatureKnowledge>["feedback"],
    },
    ancestors: [] as Array<{ id: number; [key: string]: unknown }>,
    siblings: [] as Array<{ id: number; [key: string]: unknown }>,
    children: [] as Array<{ id: number; [key: string]: unknown }>,
    source_evidence: [] as Array<{ url: string; [key: string]: unknown }>,
  };
  const knowledge = {
    ...input.knowledge,
    confirmed: [] as Array<{ ref: { id: string }; [key: string]: unknown }>,
    stale_warnings: [] as Array<{ ref: { id: string }; [key: string]: unknown }>,
    inferred: [] as Array<{ ref: { id: string }; [key: string]: unknown }>,
    candidate_links: [] as Array<{ entity_id: string; [key: string]: unknown }>,
  };

  const manifest: BriefManifest = {
    max_bytes: maxBytes,
    used_bytes: 0,
    truncated: false,
    l1_compacted: false,
    omitted,
    next_calls: [],
  };

  const measure = () => {
    manifest.truncated = omitted.length > 0;
    manifest.l1_compacted = l1Compacted;
    manifest.next_calls = [...nextCalls];
    manifest.used_bytes = 0;
    const base = utf8Bytes({ gates, current_task: currentTask, branch_context: branchContext, knowledge, manifest });
    // Account for up to 5 digits of used_bytes itself.
    return base + 8;
  };

  // Reserve a small cushion for manifest entries appended during packing.
  const canFit = () => measure() <= maxBytes;

  if (!canFit()) {
    l1Compacted = true;
    const totalPending = gates.pending_feedback.length;
    const totalQuestions = gates.unanswered_questions.length;
    gates.workflow_reason = clampText(gates.workflow_reason, 120);
    gates.pending_feedback = gates.pending_feedback.slice(-5).map((item) => ({
      ...item,
      text: clampText(item.text, 100),
    }));
    gates.unanswered_questions = gates.unanswered_questions.slice(0, 5).map((item) => ({
      ...item,
      text: clampText(item.text, 100),
    }));
    if (totalPending > 5 || totalQuestions > 5) {
      omit({
        layer: "L1",
        kind: "gates",
        id: input.ticketId,
        reason: "l1_compacted",
        next_call: `ticket_get({ id: ${input.ticketId}, include_full_revisions: false })`,
      });
    }
  }

  // Reserve space for feature contradictions and exact revision citations before task prose.
  const feature = input.branchContext.feature_knowledge ?? {
    feature_ticket_id: null,
    unresolved_contradiction_count: 0,
    revisions: [],
    links: [],
    contradictions: [],
    feedback: [],
  };
  function packFeature<T>(kind: string, entries: T[], target: T[]) {
    for (const entry of entries) {
      target.push(entry);
      if (!canFit()) {
        target.pop();
        omit({
          layer: "L3",
          kind,
          id: feature.feature_ticket_id ?? input.ticketId,
          reason: "budget",
          next_call: `ticket_branch_history({ id: ${feature.feature_ticket_id ?? input.ticketId}, include_snapshots: true })`,
        });
        break;
      }
    }
  }
  packFeature("contradictions", feature.contradictions, branchContext.feature_knowledge.contradictions);
  packFeature("revision_links", feature.links, branchContext.feature_knowledge.links);
  packFeature("knowledge_revisions", feature.revisions, branchContext.feature_knowledge.revisions);
  packFeature("feature_feedback", feature.feedback, branchContext.feature_knowledge.feedback);

  // Layer 2: Current task (plan_steps -> execution_plan -> specification -> plan_history_deltas -> commits).
  for (const step of input.currentTask.plan_steps) {
    currentTask.plan_steps.push(step);
    if (!canFit()) {
      currentTask.plan_steps.pop();
      omit({
        layer: "L2",
        kind: "plan_steps",
        id: input.ticketId,
        reason: "budget",
        next_call: `ticket_get({ id: ${input.ticketId} })`,
      });
      break;
    }
  }

  if (input.currentTask.execution_plan) {
    currentTask.execution_plan = input.currentTask.execution_plan;
    if (!canFit()) {
      const remaining = Math.max(0, maxBytes - measure() + utf8Bytes(currentTask.execution_plan) - 64);
      if (remaining >= 120) {
        currentTask.execution_plan = clampText(input.currentTask.execution_plan, Math.floor(remaining * 0.8));
      } else {
        currentTask.execution_plan = "";
      }
      omit({
        layer: "L2",
        kind: "execution_plan",
        id: input.ticketId,
        reason: "budget",
        next_call: `ticket_get({ id: ${input.ticketId} })`,
      });
    }
  }

  if (input.currentTask.specification) {
    currentTask.specification = input.currentTask.specification;
    if (!canFit()) {
      const remaining = Math.max(0, maxBytes - measure() + utf8Bytes(currentTask.specification) - 64);
      if (remaining >= 120) {
        currentTask.specification = clampText(input.currentTask.specification, Math.floor(remaining * 0.8));
      } else {
        currentTask.specification = "";
      }
      omit({
        layer: "L2",
        kind: "specification",
        id: input.ticketId,
        reason: "budget",
        next_call: `ticket_get({ id: ${input.ticketId} })`,
      });
    }
  }

  // Newest version deltas first so the most recent decision rationale is guaranteed priority.
  for (const delta of [...input.currentTask.plan_history_deltas].sort((a, b) => b.version - a.version)) {
    currentTask.plan_history_deltas.push(delta);
    if (!canFit()) {
      currentTask.plan_history_deltas.pop();
      omit({
        layer: "L2",
        kind: "plan_version",
        id: `v${delta.version}`,
        reason: "budget",
        next_call: `ticket_branch_history({ id: ${input.ticketId}, filter: "versions" })`,
      });
    }
  }

  for (const commit of [...input.currentTask.commits].reverse()) {
    currentTask.commits.push(commit);
    if (!canFit()) {
      currentTask.commits.pop();
      omit({
        layer: "L2",
        kind: "commit",
        id: commit.commit_hash.slice(0, 12),
        reason: "budget",
        next_call: `ticket_get({ id: ${input.ticketId} })`,
      });
    }
  }

  // Layer 3: Branch context (ancestors -> children -> siblings -> source_evidence).
  for (const ancestor of input.branchContext.ancestors) {
    branchContext.ancestors.push(ancestor);
    if (!canFit()) {
      branchContext.ancestors.pop();
      omit({
        layer: "L3",
        kind: "ancestor",
        id: ancestor.id,
        reason: "budget",
        next_call: `ticket_get({ id: ${ancestor.id} })`,
      });
    }
  }

  for (const child of input.branchContext.children) {
    branchContext.children.push(child);
    if (!canFit()) {
      branchContext.children.pop();
      omit({
        layer: "L3",
        kind: "child",
        id: child.id,
        reason: "budget",
        next_call: `ticket_branch_history({ id: ${input.ticketId} })`,
      });
    }
  }

  for (const sibling of input.branchContext.siblings) {
    branchContext.siblings.push(sibling);
    if (!canFit()) {
      branchContext.siblings.pop();
      omit({
        layer: "L3",
        kind: "sibling",
        id: sibling.id,
        reason: "budget",
        next_call: `ticket_get({ id: ${sibling.id} })`,
      });
    }
  }

  for (const evidence of input.branchContext.source_evidence) {
    branchContext.source_evidence.push(evidence);
    if (!canFit()) {
      branchContext.source_evidence.pop();
      omit({
        layer: "L3",
        kind: "source_evidence",
        id: evidence.url,
        reason: "budget",
        next_call: `ticket_get({ id: ${input.ticketId} })`,
      });
    }
  }

  // Layer 4: Engine Knowledge Graph (confirmed -> stale_warnings -> inferred -> candidate_links).
  for (const entry of input.knowledge.confirmed) {
    knowledge.confirmed.push(entry);
    if (!canFit()) {
      knowledge.confirmed.pop();
      omit({
        layer: "L4",
        kind: "confirmed_knowledge",
        id: entry.ref.id,
        reason: "budget",
        next_call: `space_get({ recordType: "entity", ref: ${JSON.stringify(entry.ref)} })`,
      });
    }
  }

  for (const warning of input.knowledge.stale_warnings) {
    knowledge.stale_warnings.push(warning);
    if (!canFit()) {
      knowledge.stale_warnings.pop();
      omit({
        layer: "L4",
        kind: "stale_warning",
        id: warning.ref.id,
        reason: "budget",
        next_call: `space_search({ query: ${JSON.stringify(warning.ref.id)} })`,
      });
    }
  }

  for (const entry of input.knowledge.inferred) {
    knowledge.inferred.push(entry);
    if (!canFit()) {
      knowledge.inferred.pop();
      omit({
        layer: "L4",
        kind: "inferred_knowledge",
        id: entry.ref.id,
        reason: "budget",
        next_call: `space_search({ query: ${JSON.stringify(entry.ref.id)} })`,
      });
    }
  }

  for (const candidate of input.knowledge.candidate_links) {
    knowledge.candidate_links.push(candidate);
    if (!canFit()) {
      knowledge.candidate_links.pop();
      omit({
        layer: "L4",
        kind: "candidate_link",
        id: candidate.entity_id,
        reason: "budget",
        next_call: `space_entities({ query: ${JSON.stringify(candidate.entity_id)} })`,
      });
    }
  }

  // When tight budgets overflow, pop trailing non-L1 items and trim omitted manifest so used_bytes <= maxBytes strictly.
  const finalizeBytes = () => {
    manifest.truncated = omitted.length > 0;
    manifest.l1_compacted = l1Compacted;
    manifest.next_calls = [...nextCalls];
    manifest.used_bytes = 0;
    const payload = { gates, current_task: currentTask, branch_context: branchContext, knowledge, manifest };
    const size = utf8Bytes(payload);
    manifest.used_bytes = size + String(size).length - 1;
    return utf8Bytes(payload);
  };

  while (finalizeBytes() > maxBytes && knowledge.candidate_links.length) knowledge.candidate_links.pop();
  while (finalizeBytes() > maxBytes && knowledge.inferred.length) knowledge.inferred.pop();
  while (finalizeBytes() > maxBytes && knowledge.stale_warnings.length) knowledge.stale_warnings.pop();
  while (finalizeBytes() > maxBytes && knowledge.confirmed.length) knowledge.confirmed.pop();
  while (finalizeBytes() > maxBytes && branchContext.source_evidence.length) branchContext.source_evidence.pop();
  while (finalizeBytes() > maxBytes && branchContext.siblings.length) branchContext.siblings.pop();
  while (finalizeBytes() > maxBytes && branchContext.children.length) branchContext.children.pop();
  while (finalizeBytes() > maxBytes && branchContext.ancestors.length) branchContext.ancestors.pop();
  while (finalizeBytes() > maxBytes && currentTask.commits.length) currentTask.commits.pop();
  while (finalizeBytes() > maxBytes && currentTask.plan_history_deltas.length) currentTask.plan_history_deltas.pop();
  if (finalizeBytes() > maxBytes && currentTask.specification) currentTask.specification = "";
  if (finalizeBytes() > maxBytes && currentTask.execution_plan) currentTask.execution_plan = "";
  while (finalizeBytes() > maxBytes && branchContext.feature_knowledge.feedback.length)
    branchContext.feature_knowledge.feedback.pop();
  while (finalizeBytes() > maxBytes && branchContext.feature_knowledge.revisions.length)
    branchContext.feature_knowledge.revisions.pop();
  while (finalizeBytes() > maxBytes && branchContext.feature_knowledge.links.length)
    branchContext.feature_knowledge.links.pop();
  while (finalizeBytes() > maxBytes && branchContext.feature_knowledge.contradictions.length)
    branchContext.feature_knowledge.contradictions.pop();
  while (finalizeBytes() > maxBytes && omitted.length > 1) omitted.pop();
  if (finalizeBytes() > maxBytes) {
    l1Compacted = true;
    gates.pending_feedback = [];
    gates.unanswered_questions = [];
    if ("workspace_drift" in gates) Object.assign(gates, { workspace_drift: null });
    if ("linked_projects" in knowledge) Object.assign(knowledge, { linked_projects: [] });
    currentTask.plan_steps = [];
    omit({
      layer: "L1",
      kind: "ticket_context",
      id: input.ticketId,
      reason: "l1_compacted",
      next_call: `ticket_get({ id: ${input.ticketId} })`,
    });
  }
  if (finalizeBytes() > maxBytes && nextCalls.size > 1) {
    const first = [...nextCalls][0];
    nextCalls.clear();
    nextCalls.add(first);
  }

  manifest.truncated = omitted.length > 0;
  manifest.l1_compacted = l1Compacted;
  manifest.next_calls = [...nextCalls];
  manifest.used_bytes = 0;
  const payload = { gates, current_task: currentTask, branch_context: branchContext, knowledge, manifest };
  manifest.used_bytes = utf8Bytes(payload);
  manifest.used_bytes = utf8Bytes(payload);
  return payload;
}
