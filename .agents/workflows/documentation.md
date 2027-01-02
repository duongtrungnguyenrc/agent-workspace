---
name: documentation
description: Classify user-provided product notes into SDD Space product and supporting tickets by purpose.
default: false
start: read_source
---

# Product documentation

> Start at `read_source` and follow each stage's `next`. A branch chooses the next stage from its conditions; `end` finishes the task.

Run this workflow when the user asks to create, organize, or update product documentation, user stories, use cases, scenarios, requirements, or acceptance criteria from material they provide. To infer stories from existing code instead, run `codebase-bootstrap`.

Holds for every stage:

- All product documentation lives in SDD Space ticket `specification` fields. Never create or maintain `documents/**`, `document.md`, product-doc `progress.md`, or `.agents/processes/**` files.
- Keep this workflow on product and supporting records. For an implementation request, use `task-planning` to explore the code, draft task plans and hand approved work to `task-implementation`.
- Source fields carry external references or imported raw input, never local document paths.
- See [the use-sdd-space skill](../skills/use-sdd-space/SKILL.md) for the ticket model and [ticket-templates.md](../skills/spec-driven-development/references/ticket-templates.md) for specification shapes and the use case writing standard. See the [worked order submission plan](../skills/spec-driven-development/references/order-submission-plan.md) for concrete inputs, outcomes and verification.

## Read the product source

> key: `read_source` · gate: `none` · next: `shape` · capabilities: `requirement-source`

Read `PROJECTS.md` when it exists and follow it.

If the user references an external ticket, resolve the `requirement-source` provider for the project's source type using [Context capabilities](../skills/use-sdd-space/references/context-capabilities.md). Use supplied source material if the provider is unavailable, or ask the user for the content. Follow [Source Tickets](../skills/use-sdd-space/references/tickets.md#source-tickets) for what to store.

Use `ticket_search` to find records and source IDs that already cover this material before creating anything new.

## Shape the story

> key: `shape` · gate: `none` · next: `ambiguous` · skills: `task-understanding`

Normalize the raw notes into a concise product story, then identify the distinct features inside it. One `group` commonly has many `feature` children; create as many as the story needs for clear review.

Use [Task Understanding](../skills/task-understanding/SKILL.md) to compare the supplied product material, source tickets, and existing specifications through 5W1H. Carry any material unresolved decisions to `ambiguous`.

For each proposed record, decide its purpose, type and allowed parent using [Choose the ticket type](../skills/spec-driven-development/references/ticket-templates.md#choose-the-ticket-type). Classify UAT and QC artifacts by what they show. Route resulting implementation work through task planning and link it to the source evidence. Carry ambiguous type or parent decisions to `clarify`.

## Does the material leave product meaning open?

> key: `ambiguous` · type: `branch`
>
> - **Yes: competing intents, conflicting actors or goals, unclear hierarchy, or acceptance that changes behavior** → `clarify`
> - **No** → `write`

A minor uncertainty that does not change product meaning is not a blocker: record it as an assumption in the ticket `specification` and continue.

## Ask the product owner

> key: `clarify` · type: `workflow` · workflow: `clarification` · next: `shape`
> Read `clarification` with `workspace_workflow_get`, run it with this ticket, then continue at `shape`.

Story work mostly produces `requirement` questions for the BA or Product Owner and `design` questions for the Designer, written in product language with no code evidence. The ticket stays on `hold` until they are answered, then shaping resumes with the answers.

## Write the tickets

> key: `write` · gate: `none` · next: `handback` · skills: `spec-driven-development`

Reuse matching records and create any missing parent before its children. Call `ticket_create` with the selected `type`, `title`, `specification`, and `parent_id` for a child. Use `group` and `feature` for the story and use cases. Give separately traceable obligations, settled choices or source artifacts their own `requirement`, `decision` or `evidence` record under an allowed parent.

Record observable success, alternative and exception scenarios, including externally visible contracts and acceptance criteria. Follow the writing standards and specification shapes in [ticket-templates.md](../skills/spec-driven-development/references/ticket-templates.md).

When updating existing documentation, read the ticket tree with `ticket_get` and use `ticket_update`, preserving parent-child links unless the user asks to reorganize.

## Hand back for review

> key: `handback` · gate: `none` · next: `end`

Return the created or updated hierarchy with ticket IDs, types and purposes. Include affected existing links and identified work that needs task planning.
