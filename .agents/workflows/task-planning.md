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

> For a run ID, use [Intake and SDD](../skills/use-sdd-space/references/tickets.md#workflow-run) for scope, evidence and transitions. For ticket-only work start at `intake` and follow each stage's `next`. A branch chooses the next stage from its conditions; `end` finishes the task.

Plan implementation requests for groups, features, tasks or external tickets. Hand approved tasks to `task-implementation`.

Holds for every stage:

- Read applicable `AGENTS.md` and `PROJECTS.md` files where present, including nested source-project instructions, and follow their scoped rules.
- Use current hook or ticket guidance. Fetch only missing context via [workspace MCP](../skills/use-sdd-space/SKILL.md). Record progress on the ticket once it exists.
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

Check scope, approval, `pending_feedback`, plan changes and relevant parent decisions. For missing details on a known ticket use `ticket_brief` with `max_bytes: 4096`. Follow relevant omissions. Request full revisions only for unresolved evidence. Inspect a group's affected features or a feature's parent and their source requirements.

## Explore the codebase

> key: `explore` · gate: `none` · next: `plan` · skills: `task-understanding, extract-project-characteristics, task-execution` · capabilities: `project-knowledge, project-memory, code-exploration`

Resolve and run the applicable `project-knowledge`, `project-memory`, and `code-exploration` providers using [Context capabilities](../skills/use-sdd-space/references/context-capabilities.md). Preserve applicable approved knowledge and mandatory pinned inputs. Treat unavailable optional memory as a recorded limitation. Use targeted repository reads when no compatible exploration provider is ready and the project permits that fallback. Record the chosen providers, provenance, and limitations in the work ticket or specification.

Only for unresolved parent scope use `ticket_search` with `query` and `parent_for: "task"` to find related tickets and the likely parent before deciding context is missing. Read `kind_detection` and `parent_suggestion` from its output.

Read each affected project's `structure.md` and `conventions.md` via `.agents/project-rules/README.md`. [Extract or refresh](../skills/extract-project-characteristics/SKILL.md) missing or stale rules. Cite paths, rule IDs and revisions. Verify actual entry points, native tests and commands. For features inspect a working example, ownership, wiring, exports and contracts. For maintenance trace callers, state, compatibility and the reproduction or characterization baseline.

For authorized independent exploration use [parallel execution](../skills/task-execution/references/parallel-execution.md). Give each agent only its scope, relevant rules, shared contracts and evidence requirements. Reconcile findings before drafting.

For conflicting or incomplete inputs use [Task Understanding](../skills/task-understanding/SKILL.md). Resolve material decisions via clarification before drafting or approval. Without a ticket ask in the conversation and preserve the answer. Record reversible assumptions.

## Specification and execution plan

> key: `plan` · gate: `approval` · next: `blocked` · skills: `spec-driven-development, test-driven-development`
> Gate: for a run, transition with the current revision and follow the returned SDD gate. For ticket-only work wait for user approval before starting.

Follow [conflict checks](../skills/use-sdd-space/references/knowledge-and-workflow.md#conflict-checks) on a blocked checkpoint or before changing a managed proposal.

For [managed planning](../skills/use-sdd-space/references/tickets.md#managed-planning-and-execution), resolve scope and reuse or create a draft task. For a run, bind one task with its run ID and confirmed parent before drafting. Read all `ticket_planning_context` pages until `planning_evidence.complete` before each `ticket_update` to the specification or plan. Refresh again before the gate. Manual intake outside a run may include the first specification at creation.

When native delegation is available, assign the SDD planner the confirmed scope, pinned source evidence and [ticket template](../skills/spec-driven-development/references/ticket-templates.md). Use its read-only proposal to prepare the specification and plans. The coordinator owns ticket writes and the SDD gate. [Native role dispatch](../skills/task-execution/references/parallel-execution.md#2-dispatch-focused-agents)

Use [Spec-Driven Development](../skills/spec-driven-development/SKILL.md#implementation-planning) for the following steps.

1. Write the [specification](../skills/spec-driven-development/references/ticket-templates.md) first. Reuse parent scenario IDs. Trace success, alternatives, boundaries and exceptions to stable acceptance IDs, contracts, observable outcomes and side effects.
2. Follow the [execution plan structure](../skills/spec-driven-development/references/ticket-templates.md#task-execution-plan) used by current task tickets. Read the existing plan or one comparable task before drafting. Start the plan with **inspected branch and full commit hash per repository**. [Recheck before approval](../skills/task-execution/references/git-workflow.md#planning-revision). Explain drift and revise invalid approaches. Keep delivery refs separate.
3. Record ticket dependencies and the scenario-to-contract coverage table before the project checklist. Use ordered top-level `- [ ]` items at column zero, grouped by affected project. Give each step a purpose, paths, dependencies, risks, acceptance IDs, ownership and evidence. Identify independent work and shared integration checks. Keep coupled work sequential.
4. Discover affected subprojects from the source Git roots, tracked manifests and build and test boundaries. For a feature spanning subprojects, keep its product spec on the feature and create scoped implementation task tickets with their own plans. Pin project rules, acceptance IDs, contracts, dependencies and native tests. Use a sibling integration task with regression checks for every affected subproject plus contract and feature checks. Across Git roots use linked tickets and pin the provider contract revision. Follow the [subproject plan fields](../skills/spec-driven-development/references/ticket-templates.md#subproject-task-plans).
5. End managed plans with one Native TDD input block. Use [TDD verification design](../skills/test-driven-development/SKILL.md#design-verification) to pin `sdd-tdd.command`, case IDs, test inputs and Red assertions. Include characterization baselines or observable manual checks where applicable, plus regressions and verification on the integrated candidate.
6. Read back the saved specification and plan. Verify every scenario and contract outcome maps to steps and named checks, including failure postconditions and cross-project integration. See the [worked order submission plan](../skills/spec-driven-development/references/order-submission-plan.md) when an example is needed.

For a bound SDD run, call `workflow_plan_validate` after saving the spec and plan. Fix its issues before requesting review. After `workflow_run_reopen_sdd`, revise the same ticket and refresh its planning context. Follow the configured SDD review gate and request a fresh implementation assignment on re-entry.

For a ticket-only `group`, `feature`, or source-ticket request, match existing child titles or source identifiers and create or update the smallest independently reviewable `task` tickets. State each proposed record's purpose, type and allowed parent using [Choose the ticket type](../skills/spec-driven-development/references/ticket-templates.md#choose-the-ticket-type). Keep the execution plan on each task and the product outcomes and verification expectations on their parent. Use revision links for applicable requirements, decisions and evidence. For a free-form task with no parent, propose the detected kind and suggested parent in one confirmation and create a top-level task only after the user accepts.

New or changed plans stay `open` and unapproved. Updating a specification or execution plan creates a new numbered version (`v2`, `v3`, ...) inside the same ticket and automatically links pending feedback events as its decision reason. When re-planning without pending feedback (or to explain the change explicitly), pass `revision_reason` to `ticket_update`; use `reason_event_ids` when narrowing linked feedback. For a bound run, call `workflow_run_transition` and wait only on a waiting gate. For ticket-only work hand the tickets back for review.

## Blocked on a decision only a human can make?

> key: `blocked` · type: `branch`
>
> - **Yes: intent, scope, UX, data contract, integration, or risk is unresolved** → `clarify`
> - **No: the plan is ready for its SDD gate** → `task_approval`

Decide with the stop list at the top of this workflow.

## Blocking questions

> key: `clarify` · type: `workflow` · workflow: `clarification` · next: `plan`
> Read `clarification` with `workspace_workflow_get`, run it with this ticket, then continue at `plan`.

Hand over the work ticket and the situation. Do not plan around an open question. When answers arrive, refresh the relevant evidence before updating the specification and plan so the answered question is linked to the new version (and add `revision_reason` when extra context helps). Changed plans return to the applicable SDD gate.

## SDD gate outcome

> key: `task_approval` · type: `branch`
>
> - **TDD entered or ticket-only approval recorded** → `handoff`
> - **Changes requested** → `plan`

When returning to `plan`, read `pending_feedback` and `plan_history` from `ticket_get` so the rejected review or comment is linked as the decision reason for the next version.

## Hand the approved task to implementation

> key: `handoff` · type: `workflow` · workflow: `task-implementation` · next: `end`
> Read `task-implementation` with `workspace_workflow_get` and follow it from its start stage. This workflow ends here.

For a run, check the TDD checkpoint and use its provisioned worktree. For ticket-only work, `ticket_get` must show `user_reviewed = true` with a non-empty execution plan. A `group` or `feature` request stops before here, because its generated tasks each need their own approval first.
