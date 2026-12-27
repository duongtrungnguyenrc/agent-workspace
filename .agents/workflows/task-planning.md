---
name: task-planning
description: Turn a SDD Space group, feature, or external source ticket into approval-ready task tickets, then hand the approved task to implementation.
default: true
implementation_scope: source/**
start: intake
layout:
  intake: 0,0
  explore: 0,186
  plan: 0,372
  blocked: 0,558
  clarify: -150,744
  handoff: 0,930
  task_approval: 150,744
---

# Task planning

> Start at `intake` and follow each stage's `next`. A branch chooses the next stage from its conditions; `end` finishes the task.

Run this workflow when the user asks to implement a SDD Space `group`, `feature`, `task`, or one or more external source tickets. It reads the request, explores the code it will touch, and produces a specification and an execution plan the user can approve. It writes no implementation code: that is the `task-implementation` workflow, which this one hands the ticket to.

Holds for every stage:

- Read applicable `AGENTS.md` and `PROJECTS.md` files where present, including nested source-project instructions, and follow their scoped rules.
- Every stage runs against SDD Space: read with `ticket_get` and record progress with `ticket_progress_log`. See [the use-sdd-space skill](../skills/use-sdd-space/SKILL.md) for the ticket model and MCP tools.
- Never create or maintain `documents/**`, `document.md`, product-doc `progress.md`, or `.agents/processes/**` files. The ticket is the record.
- Do not change implementation code here, not even a small fix found while exploring.

Stop and ask the user when:

- Analysis reveals materially different intents, task slices, parent links, product behaviors, data contracts, integrations, or risk profiles.
- Parent context is still missing after `ticket_search` and the task cannot be safely scoped alone.
- A needed dependency, API contract, external service, or permission model is unclear.
- A purely local, reversible engineering choice is not a reason to ask: record it as an assumption in the specification and continue.

## Read the ticket and its source context

> key: `intake` · gate: `none` · next: `explore` · capabilities: `requirement-source`

For an external ticket, resolve `requirement-source` for its source type and project using [Context capabilities](../skills/use-sdd-space/references/context-capabilities.md). Read the selected provider, check readiness, fetch the referenced item, and capture its stable source identity and cited evidence. If retrieval fails, use explicitly supplied source material if available or ask for the missing source. Follow [Source Tickets](../skills/use-sdd-space/references/tickets.md#source-tickets) to store the result on the SDD work ticket.

Read the requested ticket with `ticket_brief` first (falls back to `ticket_get` for full raw revisions/events). Review `gates.pending_feedback`, `current_task.plan_history_deltas`, `branch_context` (ancestors and siblings), and `knowledge.confirmed` (linked Engine KG decisions and invariants) before exploring or planning. Use `ticket_branch_history` when deeper lineage or rework history is needed. For a `group`, read its `feature` children; for a `feature`, read its parent `group`. Use their specifications and source snapshots as product context.

## Explore the codebase

> key: `explore` · gate: `none` · next: `plan` · skills: `task-understanding, extract-project-characteristics, parallel-execution` · capabilities: `project-knowledge, project-memory, code-exploration`

Resolve and run the applicable `project-knowledge`, `project-memory`, and `code-exploration` providers using [Context capabilities](../skills/use-sdd-space/references/context-capabilities.md). Preserve applicable approved knowledge and mandatory pinned inputs. Treat unavailable optional memory as a recorded limitation. Use targeted repository reads when no compatible exploration provider is ready and the project permits that fallback. Record the chosen providers, provenance, and limitations in the work ticket or specification.

Use `ticket_search` with `query` and `parent_for: "task"` to find related tickets and the likely parent before deciding context is missing. Read `kind_detection` and `parent_suggestion` from its output.

Resolve each affected original source repository in `.agents/project-rules/README.md`. Read its required `structure.md` and `conventions.md`. Use [Extract Project Characteristics](../skills/extract-project-characteristics/SKILL.md) to create missing files and refresh stale evidence or missing guidance for the affected units. Cite the documents, rule IDs and inspected revision in the task specification. Use the documented feature implementation or maintenance sections for the affected units. For features, identify the nearest working example, owned components, required registration/exports, contracts and native tests. For maintenance, trace the affected behavior to its entry point, callers, state and existing regression tests, and identify compatibility boundaries and the reproduction or characterization baseline. For mixed work, apply both. Derive concrete changes and verification commands from the registered rules; open referenced source files and confirm current applicability.

When multiple independently explorable units or projects are in scope, use [Parallel Execution](../skills/parallel-execution/SKILL.md) to collect read-only evidence in parallel. Assign separate source scopes and send the applicable project rules. Reconcile findings and cross-project contracts in the coordinating agent before writing the specification.

Use [Task Understanding](../skills/task-understanding/SKILL.md) to compare the request, ticket context, project rules, and explored behavior through 5W1H. If a material decision remains unresolved, run `clarification` with the ticket and the conflicting or missing inputs before drafting or requesting approval for the plan. Continue with supported conclusions and recorded local assumptions.

When intake has no SDD work ticket yet, ask the scoped question in the current conversation and retain the answer for the later specification. Resolve the decision before entering the plan approval gate. The post-plan `blocked` branch checks for any remaining or newly surfaced decision.

## Specification and execution plan

> key: `plan` · gate: `approval` · next: `blocked`
> Gate: stop until the user approves the execution plan; `ticket_move` refuses to start an unapproved task.

Read this stage before writing anything: `ticket_get` names the workflow and current stage, and `workspace_workflow_get` with `name: "task-planning"` returns this workflow.

Use the [ticket templates and scenario and contract standard](../skills/write-product-specs/references/ticket-templates.md) to rewrite the raw requirement into a Markdown specification. Trace applicable success, alternative and exception paths to acceptance criteria and affected contracts. Reuse parent scenario IDs for a scoped task. Use `ticket_create` for a first specification and `ticket_update` for revisions. Write the specification before the plan. See the [worked order submission plan](../skills/write-product-specs/references/order-submission-plan.md) for concrete inputs, outcomes and verification.

Write the execution plan as top-level Markdown checklist items (`- [ ]` at column 0); indented items are supporting detail and are not tracked. Group the plan by the child projects that actually exist inside the implementation scope. Name what changes, why, the files or modules, the order, dependencies, tests to add or change, and the real risks. `approve` refuses a plan with no top-level checklist item. Before requesting approval, read back the specification and plan. Check that each in-scope scenario and contract outcome has an implementation step and named verification case, including exception postconditions and integration checks.

For parallelizable work, identify independent checklist items, their acceptance IDs, prerequisites, source/test ownership, shared contracts and integration checks. Record which work must complete before other items start. Keep small or coupled work sequential. Use the same checklist and approval for the resulting plan.

Give each observable acceptance criterion a stable ID and identify its native test runner, test path and fixtures, expected behavior, and stable ID for the expected Red assertion failure. Use the target project's documented native test source set for the affected module. Plan small Red–Green–Refactor cycles before implementation using [test-driven implementation](../skills/task-implement/references/test-driven-implementation.md). For behavior-preserving changes, identify passing characterization tests to run before and after refactoring. For outcomes requiring specialized or manual verification, specify the observable check and required evidence. Include the project's complete documented regression-suite commands and final candidate verification in the checklist. Identify the affected public flows, project rule IDs and cross-project boundaries for the implementation workflow's [agent worktree review](../skills/review-worktree/SKILL.md).

For a `group`, `feature`, or source-ticket request, use `ticket_create` or `ticket_update` for the smallest independently reviewable tasks by matching existing child titles or source identifiers. Provide `type` and `parent_id` where applicable. For a free-form task with no parent, propose the detected kind and suggested parent in one confirmation and create a top-level task only after the user accepts.

New or changed plans stay `open` and unapproved. Updating a specification or execution plan creates a new numbered version (`v2`, `v3`, ...) inside the same ticket and automatically links pending feedback events as its decision reason. When re-planning without pending feedback (or to explain the change explicitly), pass `revision_reason` to `ticket_update`; use `reason_event_ids` when narrowing linked feedback. Stop and hand the tickets back for review.

## Blocked on a decision only a human can make?

> key: `blocked` · type: `branch`
>
> - **Yes: intent, scope, UX, data contract, integration, or risk is unresolved** → `clarify`
> - **No: the plan is approved and ready to build** → `task_approval`

Decide with the stop list at the top of this workflow.

## Blocking questions

> key: `clarify` · type: `workflow` · workflow: `clarification` · next: `plan`
> Read `clarification` with `workspace_workflow_get`, run it with this ticket, then continue at `plan`.

Hand over the work ticket and the situation. Do not plan around an open question. When answers arrive, refresh the relevant evidence before updating the specification and plan so the answered question is linked to the new version (and add `revision_reason` when extra context helps). Changed plans return for approval.

## Pending user review and approval

> key: `task_approval` · type: `branch`
>
> - **Yes** → `handoff`
> - **No** → `plan`

When returning to `plan`, read `pending_feedback` and `plan_history` from `ticket_get` so the rejected review or comment is linked as the decision reason for the next version.

## Hand the approved task to implementation

> key: `handoff` · type: `workflow` · workflow: `task-implementation` · next: `end`
> Read `task-implementation` with `workspace_workflow_get` and follow it from its start stage. This workflow ends here.

Only an approved task crosses this line: `ticket_get` must show `user_reviewed = true` with a non-empty execution plan. A `group` or `feature` request stops before here, because its generated tasks each need their own approval first.
