import { z } from "zod";
import { workflowArtifactKind, workflowPhase } from "./workflow-run.ts";
import { nativeArgument, nativeExecutable, nativeTddPlan, repositoryPath, testCaseId } from "./verification.ts";
import { id } from "./v0.ts";

const text = z.string().trim().min(1);
const subprojectPath = repositoryPath.refine((path) => path !== "." && !path.split("/").includes(".git"));
const subprojectLayout = z.strictObject({
  projects: z.array(subprojectPath),
  coordinator_scope: z.array(subprojectPath).optional(),
  evidence: z.record(subprojectPath, z.array(subprojectPath)).optional(),
  gitlinks: z.array(subprojectPath).optional(),
});
export const intakeSummary = z.strictObject({
  schema_version: z.literal(1),
  kind: z.literal("intake_summary"),
  request_type: z.enum(["new", "resume"]),
  matched_run_id: z.string().uuid().nullable(),
  clarification_decisions: z.array(
    z.strictObject({
      question: text,
      answer: text,
      actor: text,
      decided_at: text,
    }),
  ),
  kg_refs: z.array(
    z.strictObject({
      ticket_id: z.int().positive(),
      revision_id: z.int().positive(),
      relation: text,
    }),
  ),
  code_refs: z
    .array(
      z.strictObject({
        path: text,
        commit: z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/),
        summary: text,
      }),
    )
    .min(1),
  open_questions: z.array(text).length(0),
});

export const workflowArtifact = z.strictObject({
  id: z.string().uuid(),
  run_id: z.string().uuid(),
  phase: workflowPhase,
  schema_version: z.literal(1),
  kind: workflowArtifactKind,
  source_refs: z.array(z.string()),
  payload: z.record(z.string(), z.unknown()),
});
export type WorkflowArtifact = z.infer<typeof workflowArtifact>;

export const gitCommitId = z.string().regex(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/);
const trackedPath = repositoryPath.refine((path) => path !== "." && !path.split("/").includes(".git"));
export const featureTaskPlan = z.strictObject({
  repository: trackedPath,
  base_commit: gitCommitId,
  feature_revision_id: z.int().positive(),
  project: repositoryPath,
  project_evidence: z.array(trackedPath).optional(),
  write_scope: z.array(trackedPath).min(1),
  rule_ids: z.array(text).min(1),
  acceptance_ids: z.array(text).min(1),
  provides: z.array(text).optional(),
  consumes: z.array(text).optional(),
  depends_on: z.array(z.int().positive()).optional(),
});
export const integratedVerificationPlan = z.strictObject({
  tasks: z.array(z.int().positive()).min(1).optional(),
  checks: z
    .array(
      z.strictObject({
        id,
        kind: z.enum(["contract", "regression", "feature"]),
        project: repositoryPath.optional(),
        executable: nativeExecutable,
        command: z.array(nativeArgument).max(40),
        cwd: repositoryPath.optional(),
        testFiles: z.array(trackedPath).min(1).max(100),
        testIds: z.array(testCaseId).min(1).max(1000),
      }),
    )
    .min(1),
  external_contracts: z
    .array(
      z.strictObject({
        contract: text.regex(/^CT-[A-Za-z0-9]+$/),
        ticket_id: z.int().positive(),
        knowledge_revision_id: z.int().positive(),
        repository: trackedPath,
        commit: gitCommitId,
        provider_path: trackedPath,
        consumer_path: trackedPath,
        mode: z.enum(["artifact", "commit"]),
      }),
    )
    .optional(),
});
export type IntegratedVerificationPlan = z.infer<typeof integratedVerificationPlan>;
const worktreeBinding = z.strictObject({
  checkout: text,
  repository: text,
  branch: text,
  base_commit: gitCommitId,
});
const featureBinding = z.strictObject({ ticket_id: z.int().positive(), knowledge_revision_id: z.int().positive() });

export const specArtifact = z.strictObject({
  schema_version: z.literal(1),
  kind: z.literal("spec_artifact"),
  run_id: z.string().uuid(),
  ticket_id: z.int().positive(),
  parent_decision: z.strictObject({
    mode: z.enum(["standalone", "link"]),
    parent_id: z.int().positive().nullable(),
    decided_by: z.literal("user"),
    decided_at: text,
  }),
  spec_revision_id: z.int().positive(),
  plan_revision_id: z.int().positive(),
  knowledge_revision_id: z.int().positive(),
  source_refs: z.array(text),
  specification_excerpt: text.max(4000),
  plan_steps: z
    .array(
      z.strictObject({
        step_id: text,
        title: text,
        depends_on: z.array(text),
        parallel_group: text.nullable(),
        write_scope: z.array(text),
        acceptance_ids: z.array(text),
        project: text.optional(),
        project_evidence: z.array(subprojectPath).optional(),
        rule_ids: z.array(text).optional(),
        provides: z.array(text).optional(),
        consumes: z.array(text).optional(),
        native_tdd: nativeTddPlan.optional(),
        ticket_id: z.int().positive().optional(),
        plan_revision_id: z.int().positive().optional(),
        knowledge_revision_id: z.int().positive().optional(),
      }),
    )
    .min(1),
  subprojects: subprojectLayout.optional(),
  integration_base: gitCommitId.optional(),
  previous_spec_id: z.uuid().optional(),
  integration: integratedVerificationPlan.optional(),
  feature: featureBinding.optional(),
  worktree: worktreeBinding,
});

export const tddReport = z.strictObject({
  schema_version: z.literal(1),
  kind: z.literal("tdd_report"),
  run_id: z.string().uuid(),
  ticket_id: z.int().positive(),
  commit: gitCommitId,
  worktree: worktreeBinding,
  steps: z.array(z.strictObject({ step_id: text, status: z.literal("completed") })).min(1),
  tdd_event_id: z.int().positive(),
  verification_event_id: z.int().positive(),
  feature: featureBinding.optional(),
  task_ids: z.array(z.int().positive()).optional(),
});

export const workflowPullRequest = z.object({
  id: text.max(200),
  url: z.url({ protocol: /^https?$/ }),
  head: gitCommitId,
  state: z.enum(["open", "merged"]),
  merge_commit: gitCommitId.optional(),
});

export const deliveryReport = z.strictObject({
  schema_version: z.literal(1),
  kind: z.literal("delivery_report"),
  run_id: z.string().uuid(),
  ticket_id: z.int().positive(),
  commit: gitCommitId,
  pull_request: workflowPullRequest.extend({ state: z.literal("merged"), merge_commit: gitCommitId }),
  worktree_removed: z.literal(true),
});
