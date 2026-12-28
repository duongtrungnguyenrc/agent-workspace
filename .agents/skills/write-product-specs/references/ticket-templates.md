# SDD Space Product Documentation Templates

Use these templates as SDD Space ticket content. They are not local file templates.

## `group` Ticket Specification

A `group` is the user-story level: a coherent product capability that owns one or more `feature` tickets.

```markdown
# User Story

As a <actor>, I want <capability>, so that <outcome>.

## Context

- <product context>
- <user or business problem>

## Goals

- <goal>

## Features

- <Verb Noun>: <one-line goal>
- <Verb Noun>: <one-line goal>
- <Verb Noun>: <one-line goal>

## Acceptance Criteria

- AC-001: Given <context>, when <action>, then <expected result>.

## Constraints

- <product, business, UX, data, or technical constraint>

## Out of Scope

- <explicit non-goal>

## Open Questions

- <question or decision needed>

## Assumptions

- <assumption made because source material was incomplete>
```

## `feature` Ticket Specification

A `feature` is one use case: a distinct actor-system goal under its `group`, written as `Verb Noun`.

```markdown
# <Verb Noun>

## Context

- User Story: <story summary>
- Actor: <primary actor>
- Goal: <what the actor wants to achieve>

## Preconditions

- <required user/session/data/system condition>

## Trigger

- <event that starts the use case>

## Main Flow

SCN-001. <successful outcome>

1. <Actor> <does a meaningful action>.
2. System <responds with visible or meaningful behavior>.
3. <Actor> <continues the task>.
4. System <validates, records, calculates, routes, or displays the outcome>.

## Alternative Flows

- SCN-002. <valid alternate path and originating main-flow step>
  1. <step>
  2. <system response>

## Exception Flows

- SCN-003. <failure condition and originating main-flow step>
  1. System <detects or receives the failure>.
  2. System <prevents inconsistent state, rolls back, retries, or reports the error>.
  3. System <shows a useful message or recovery action>.

## Postconditions

- <observable outcome and persisted state after each applicable flow>

## Contracts

- CT-001: <actor or consumer, inputs, business constraints, outcomes, and externally visible failure or recovery rules>

## Business Rules

- BR-001: <business rule>

## Acceptance Criteria

- AC-001: Given <context>, when <action>, then <expected result>.

## Open Questions

- <question or decision needed>

## Assumptions

- <assumption made because source material was incomplete>
```

## `task` Ticket Specification

Use task templates only when implementation has been requested and the current codebase has been explored, or when the user gives source tickets that should become agent work tickets with implementation plans. Do not create task tickets during story-building from idea documents.

```markdown
# Implementation Task

## Product Context

- Group: <story summary>
- Feature: <Verb Noun>
- Scenarios: <parent ticket ID and scoped scenario IDs, or define local scenarios for standalone work>
- Contracts: <contract IDs, authoritative schemas or rules, and boundaries affected by this slice>

## Objective

- <implementation objective>

## Acceptance Criteria

- AC-001 (SCN-001, CT-001): Given <state>, when <trigger>, then <observable outcome and state>.

## Constraints

- <scope, compatibility, data, UX, or integration constraint>

## Out of Scope

- <explicit non-goal>
```

## `task` Execution Plan

Create this only after enough source exploration to produce a grounded plan. Group by the child projects that actually exist inside the workflow's implementation scope, such as `source/backend`, `source/frontend`, or `source/mobile`. If source exploration is not sufficient, leave the task `execution_plan` empty or mark it as requiring exploration instead of inventing file paths or implementation steps.

```markdown
# Execution Plan

## Planning revision

| Repository | **Inspected branch** | **Full commit hash** | Relevant local changes |
| --- | --- | --- | --- |
| source/<project> | **`<branch or detached HEAD>`** | **`<full hash>`** | <clean or paths and evidence> |

Before edits on start or resume, compare each implementation checkout with its recorded revision. Log whether the approach still fits and propose a plan update if needed.

## Scenario and contract coverage

| Scenario | Acceptance criteria | Contracts | Checklist step | Verification |
| --- | --- | --- | --- | --- |
| SCN-001 <success> | AC-001 | CT-001 | P1 | <test case ID> |
| SCN-002 <valid alternative> | AC-002 | CT-001 | P1 | <test case ID> |
| SCN-003 <exception> | AC-003 | CT-001 | P1 | <test case ID> |

## source/<child-project>

- [ ] P1. Deliver <observable behavior> through <entry point>.
  - Scope and order: <owned paths, reason for the change, prerequisites, registration and integration points>.
  - Behavior by scenario: <SCN/AC IDs, preconditions, trigger, expected result and final state, plus the implementation decision and applicable recovery>.
  - Contracts: <CT IDs, producer/consumer responsibilities, compatibility and integration checks>.
  - Red: <runner, test path, case IDs, fixtures, command and intended failing assertion IDs>.
  - Green and refactor: <expected test outcomes and commands to replay>.
  - Risks: <relevant mitigation and evidence of completion>.
- [ ] P2. Verify the integrated candidate.
  - Run <focused, complete regression and relevant smoke commands>.
  - Record <candidate revision, results and manual evidence if applicable>.
```

Each checklist item starts at column 0 so the ticket can track it. Indent supporting bullets directly below the item. The runtime injects up to 1,500 characters until the next unindented line. Put the acceptance IDs, critical exceptions, contract references and expected evidence first. Include dependencies and ownership across projects. For small tasks, inline the coverage mapping under the relevant checklist item.

## Scenario and Contract Writing Standard

1. Define each applicable success, valid alternative, and exception as a distinct scenario with a stable `SCN-…` ID. Record actor or caller, preconditions and representative data, trigger, observable results, and final state. For a branch, name the condition and the main-flow step it branches from when applicable. Keep IDs stable across revisions and qualify inherited IDs with their ticket when scope is ambiguous.
2. Review credible cases at the affected boundaries. Consider empty and invalid input, value boundaries, authorization, missing or stale state, duplicates, retries, concurrent changes, and downstream failure or partial completion. For applicable exceptions, state the error or UX outcome, writes and side effects that occur, and who can retry or recover and under what conditions. A decision table works well for combinations that change the outcome.
3. Give each affected boundary a `CT-…` ID or cite an existing stable contract. In a feature ticket, describe the externally observable guarantee in product language. In a task and plan, name the producer, consumers, operation or event, authoritative schema and revision, required/optional fields, defaults and invariants, permissions, success and error shapes, and applicable retry, idempotency or ordering semantics. For data or schema changes, document impact on existing consumers and records, migration or rollout order, and recovery when relevant. Use the project's established contract format and link to the source of truth.
4. Give each observable criterion an `AC-…` ID. Use Given/When/Then for examples and a table for cases that share steps and vary inputs or expected outputs. Link every in-scope scenario to acceptance criteria and applicable contracts, then link each criterion to a plan step and named verification case. For outcomes that require manual verification, specify setup, action, expected result and evidence to capture.
5. Keep the detail proportional to the change. Reference stable existing rules and inherited scenarios. Route open decisions that change behavior or compatibility through clarification. Before handback, read the ticket back and check that the plan covers each scoped scenario, including its exception outcomes, with grounded paths and verification.

### Worked example

Read the [complete order submission plan](order-submission-plan.md) for concrete scenarios, request and response examples, failure recovery, and test commands. Each cited standard is paired with its application in the plan. When citing a standard or precedent in a real plan, show the specific input, resulting behavior and verification it informs. Use the target project's own paths, fixtures and contracts.

## Feedback-Driven `group` Ticket Specification

When human-managed UAT or QC feedback is not naturally a user story but needs related implementation tasks, model it as a top-level `group` ticket (or a `feature` under an existing group) and link the tasks beneath it.

```markdown
# <Feedback Group>

## Source Context

- Source system: <configured-source-type>
- Source tickets: <ids or links>
- Discovered summary: <what the source material says>

## Feedback Theme

- <shared behavior, screen, defect class, or acceptance gap>

## Work Tickets

- <task title>: <implementation objective>

## Open Questions

- <question needing product, QA, or stakeholder decision>
```

## Content Guidance

- Keep product-facing docs in `group` and `feature` ticket specifications.
- List every distinct feature in the `group` ticket specification, then create a separate `feature` child ticket for each item in that list.
- A single `group` may have many `feature` children; split them by distinct actor intent, workflow, business outcome, or acceptance area.
- During story-building, stop at `group -> feature[]`.
- Keep task context in `task` ticket specifications only after implementation is requested.
- Keep approval-required implementation plans in `task` ticket `execution_plan` fields only after source exploration.
- For external source tickets, fetch/explore the source with the relevant user-provided skill first, then store `source_type`, `source_id`, `source_url`, `source_snapshot`, and relevant `source_evidence` on the SDD Space work ticket. Preserve useful images and links instead of reducing the source to text only. Do not mirror source tickets as separate SDD Space tickets.
- Use top-level `task` tickets when source-ticket-driven work is not naturally part of a `group/feature` hierarchy. Ask the user before linking a standalone task to an existing parent.
- During analysis, stop and ask before writing tickets when multiple intents, actors, workflows, ticket hierarchies, acceptance meanings, or product/UX/data decisions would produce different documentation. Record only minor non-behavioral assumptions directly in the ticket.
- Do not create local `documents/**`, `document.md`, product-doc `progress.md`, `.agents/processes/**/plan.md`, or `.agents/processes/**/progress.md` files as part of this skill.
- Use SDD Space task ticket progress, events, commits, branch, PR, pipeline, action items, and action events for implementation trace.
- Use SDD Space IDs and parent-child links as the durable navigation structure.

## Open Question Sets

Record blocking questions per audience with `ticket_questions` using `id`, `category`, and literal Markdown in `questions`. Validate with `dry_run: true` before writing; the tool rejects text that does not fit the category.

```markdown
<!-- requirement.md: BA / Product Owner. Observable behavior and the decision needed. No paths, identifiers, or implementation terms. -->

- When a recipient is disabled after the email is scheduled, should the preview still greet them by name?
- Is the greeting expected to change per recipient, or stay fixed to the first enabled recipient?
```

```markdown
<!-- technical.md: Tech Lead / Developers. Cite the evidence and the options. -->

- `buildGreeting()` in `src/preview/greeting.ts` greets the first enabled recipient; should disabled recipients be filtered in `RecipientRepository.listEnabled()` instead, so all previews share one rule?
- The `recipients.enabled` flag is nullable in the current migration; treat `NULL` as enabled or disabled?
```

## Use Case Writing Standard

Applies to every `group` and `feature` specification:

- Name use cases with `Verb + Noun`, such as `Create Invoice`, `Approve Order`, or `Reset Password`.
- Split use cases by distinct actor intent or system outcome. Prefer several focused use cases under one `group` over one oversized use case with unrelated flows.
- Focus on what the actor and system do, not implementation details such as service names, repositories, database tables, or framework calls.
- Write main flows as meaningful steps alternating between actor action and system response where applicable.
- Separate valid business alternatives from exceptions. Alternative flows still complete or redirect the business goal; exception flows describe failure or inability to complete.
- Keep business rules separate when they are reusable, complex, or referenced by multiple steps.
- One `group` commonly has many `feature` children. Do not collapse unrelated goals into one broad feature because they share a group.
