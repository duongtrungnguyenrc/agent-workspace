---
name: codebase-bootstrap
description: Explore an existing codebase and create the SDD Space group and feature tickets that describe the product it already implements.
default: false
start: confirm_index
---

# Codebase bootstrap

> Start at `confirm_index` and follow each stage's `next`. A branch chooses the next stage from its conditions; `end` finishes the task.

Run this workflow only when the user explicitly asks to auto-generate, infer, scan, or bootstrap user stories or use cases from the current project. Never run it implicitly during implementation, bug fixing, or story-writing from material the user provides; that material goes to the `documentation` workflow.

Holds for every stage:

- The output is a product map inferred from code: `group -> feature[]` and never `task` tickets. This is documentation discovery, not implementation planning.
- Evidence and assumptions for each cluster live in the ticket `specification`, and the origin is marked with source fields using the actual exploration source type.
- See [the use-sdd-space skill](../skills/use-sdd-space/SKILL.md) for the ticket model and [ticket-templates.md](../skills/spec-driven-development/references/ticket-templates.md) for specification shapes and the use case writing standard. See the [worked order submission plan](../skills/spec-driven-development/references/order-submission-plan.md) for concrete inputs, outcomes and verification.

## Confirm the index

> key: `confirm_index` · gate: `none` · next: `scan` · capabilities: `code-exploration`

Resolve `code-exploration` using [Context capabilities](../skills/use-sdd-space/references/context-capabilities.md). Confirm the selected provider has a usable project index or a supported structural scan. If neither is available, report the provider-specific setup needed before scanning. Whole-project mapping requires this coverage.

## Scan the product surface

> key: `scan` · gate: `none` · next: `cluster` · skills: `task-execution`

Explore with the selected provider first, focusing on the entry points that reveal product features: app routes, screens, pages, controllers, handlers, and navigation; sidebar, menu, tab, route registry, layout shell, and permission-gated modules; API route groups, service boundaries, GraphQL resolvers, background jobs, and mobile screens; and existing tests or fixtures that describe workflows.

When several product domains can be scanned independently, use [Parallel Execution](../skills/task-execution/references/parallel-execution.md) for read-only exploration with the selected provider. Return source-linked feature evidence; the coordinating agent reconciles overlapping domains and owns ticket creation.

Use text search only for literal labels, menu text, route strings, or after the selected provider has identified a file.

## Cluster into features

> key: `cluster` · gate: `none` · next: `ambiguous` · skills: `task-understanding`

Group the findings into coherent product capabilities, each with the code evidence behind it. Before creating anything, list existing tickets with `list --json` and prefer updating an inferred `group` or `feature` whose title or source evidence clearly matches.

Use [Task Understanding](../skills/task-understanding/SKILL.md) to compare discovered capabilities with matching tickets and source evidence through 5W1H. Carry material unresolved actor, scope, or ownership decisions to `ambiguous`.

## Is the product map ambiguous?

> key: `ambiguous` · type: `branch`
>
> - **Yes: several reasonable maps, unclear ownership, overlapping clusters, or a non-user-facing area** → `ask`
> - **No** → `create`

Uncertainty only about labels or minor grouping is not a blocker: record the assumption in the ticket `specification` and continue.

## Ask before deciding the map

> key: `ask` · type: `workflow` · workflow: `clarification` · next: `cluster`
> Read `clarification` with `workspace_workflow_get`, run it with this ticket, then continue at `cluster`.

Ask one concise question naming the discovered options. When the question belongs to an existing ticket and needs a product owner or designer rather than the developer in the chat, the clarification flow records and routes it; clustering resumes with the answer.

## Create the ticket tree

> key: `create` · gate: `none` · next: `handback` · skills: `spec-driven-development`

Create a `group` per capability and `feature` children for distinct actor goals, scenarios, or acceptance areas. Record the evidence and the assumptions in `specification`, and mark the origin with source fields:

Call `ticket_create` with `type: "group"`, `title`, `specification`, `source_type`, and `source_snapshot`. For each feature call it with `type: "feature"` and add `parent_id` from the group result.

Do not create `task` tickets here. If an inferred area is not story-shaped, ask before representing it as a top-level task.

## Hand back for review

> key: `handback` · gate: `none` · next: `end`

Return the created or updated hierarchy with ticket ids and the main code evidence per cluster, then stop for user review. Implementation planning is a separate request that rescans the code.
