# SDD Space Product Documentation Templates

Use these templates as SDD Space ticket content. They are not local file templates.

## Choose the ticket type

Before each ticket creation, state the purpose, explicit `type`, and valid parent (or standalone scope). Search for an existing record with that purpose first. Ticket kind such as fix or maintenance describes work within a type. If the purpose or parent is ambiguous, confirm it before writing. Create only records with distinct roles.

| Type | Valid parent | Owns |
| --- | --- | --- |
| `group` | None | A broader user goal or product capability, its outcomes, and the features or work that contribute to it |
| `feature` | `group` | A distinct use case, product scenarios, shared contracts, acceptance criteria, and feature-level verification expectations |
| `task` | `group`, `feature`, or approved standalone | One independently reviewable executable unit with a scoped `execution_plan`. An integration task owns the executable verification for a Git root |
| `requirement` | `feature` | A separately traceable obligation or constraint, its source, and how to observe satisfaction. Link it to implementing work using revision relationships |
| `decision` | `feature` or `requirement` | A settled choice, its rationale and affected outcomes. Record unresolved choices as questions until decided |
| `evidence` | `feature`, `task`, `requirement`, or `decision` | A traceable observation, verification result, review or artifact with its source and what it verifies |

Keep outcomes, verification criteria and linked evidence on the product records. Put commands, task steps, Git scope, resource ownership and executable integration checks on the responsible `task`. Every task should have a concrete result, one write boundary and one set of verifiable acceptance outcomes. Split independent changes into separate tasks and record real dependencies. A requirement, decision or evidence record can inform or verify a task through links.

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

- Group: <story summary or Standalone>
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

Use the structure of the current SDD Space task plans. SDD-4 through SDD-11 share the headings below. SDD-8 illustrates the coverage matrix and SDD-5 illustrates a longer checklist. Read the current task first. For a fresh plan, use one comparable task in the same project or group when available. Fetch its `execution_plan` with `ticket_get` and a small `events_limit`. Reuse the structure and level of detail. Derive every revision, dependency, path, test and assertion from the target task. If exploration is incomplete, finish it before writing the plan.

Use the following Markdown as the literal `execution_plan` value, replacing placeholders and removing the outer fence. Retain the inner native test block.

````markdown
# Execution Plan

## Planning revision

| Repository | **Inspected branch** | **Full commit hash** | Relevant local changes |
| --- | --- | --- | --- |
| <workspace / project> | **`<branch or detached HEAD>`** | **`<full SHA>`** | <clean or affected paths and impact> |

Dependencies: <SDD IDs and the prerequisite each supplies, or None>.

## Scenario and contract coverage

| Scenario | Acceptance criteria | Contracts | Checklist step | Verification |
| --- | --- | --- | --- | --- |
| SCN-001 <success> | AC-001 | CT-001 | P1, P2, P3 | TDD-01 |
| SCN-002 <alternative> | AC-002 | CT-001 | P1, P2 | TDD-02 |
| SCN-003 <exception and recovery> | AC-003 | CT-002 | P1, P3 | TDD-03 |

## <project name>

- [ ] P1. Reproduce <missing behavior> in native tests.
  - acceptance_ids: AC-001, AC-002, AC-003
  - write_scope: <test and fixture paths relative to the Git root>
  - Scope: <test paths, fixtures and public entry points>.
  - Cases: TDD-01 <exact native case name>, TDD-02 <alternative>, TDD-03 <exception and recovery>.
  - Red: Run `<focused command>` and confirm `<expected assertion ID>`.
- [ ] P2. Implement <behavior> in <owning component>.
  - acceptance_ids: AC-001, AC-002
  - write_scope: <owned implementation paths>
  - depends_on: P1.
  - Scope: <owned paths and integration boundaries>.
  - Behavior: <contract, state change and compatibility requirements>.
  - Verify: <named cases, Green command and refactor checks>.
- [ ] P3. Integrate <consumer or adapter> with <component>.
  - acceptance_ids: AC-001, AC-003
  - write_scope: <registration, caller and test paths>
  - depends_on: P2.
  - Scope: <registration, caller and test paths>.
  - Behavior: <observable result, failure handling and retry>.
  - Verify: <named cases and integration command>.
- [ ] P4. Verify the integrated candidate.
  - acceptance_ids: AC-001, AC-002, AC-003
  - write_scope: <paths that verification may update>
  - depends_on: P3.
  - Run <native replay, full regression, build and applicable smoke commands>.
  - Run `review-worktree`, resolve findings and repeat affected checks. Record the candidate and evidence before the applicable delivery gate.

## Native TDD input

```sdd-tdd
{"criterionId":"AC-001","testId":"<exact native case name>","expectedRedAssertion":"<expected assertion ID>","testFiles":["<repository-relative test path>"],"command":["<absolute native executable>","<runner argument>"]}
```
````

- Call `workflow_plan_validate` on a bound SDD draft. Resolve its issues before requesting approval. The runtime rechecks the template on approval and before entering TDD.
- Keep the section order and coverage columns. Use one revision row per inspected Git root. Compare the actual checkout with that revision on start and resume. List ticket prerequisites under Dependencies and step prerequisites under their checklist items.
- Map every scoped scenario to its specification IDs, all relevant steps and named verification cases. Describe each case once under Cases. Keep the same IDs across revisions. Use the project's case prefixes and actual rule IDs.
- Group steps under the real project name. Number them consecutively across the plan. Adapt the number of steps to the work, combining or splitting implementation and integration as needed. Each top-level item must be independently verifiable. Keep the final integrated check explicit.
- Start each `- [ ] P1. ...` item at column zero. Indent supporting bullets by two spaces. The runtime injects up to 1,500 characters until the next unindented line. Put scope, acceptance IDs, critical behavior and verification first.
- For a bound run, use one configured Git root. Put `acceptance_ids`, `write_scope`, `depends_on` and applicable `parallel_group` fields directly under the relevant item. Use comma-separated IDs and repository-relative paths. Only group independent steps with disjoint write scopes. The engine reads the exact first token, so `depends_on: P1.` references `- [ ] P1. ...`. The coverage table uses `P1` for readability.
- End a runtime plan with exactly one `sdd-tdd` block. Match the criterion, exact test name and Red assertion to the planned native case. Have the planning agent derive the command from the target project’s native runner and include every pinned test input, fixture, configuration and reporter path. Use the [native verification procedure](../../test-driven-development/references/native-verification.md#runtime-work-tickets) for execution.

### Subproject task plans

Use `sources` in `sdd.workspace.json` to locate the code. Inspect the Git roots, tracked workspace and package manifests, build and test entry points, and project rules. Project paths are relative to their Git root and can be nested. For a project without a recognized manifest, cite tracked build, test or ownership evidence. Root-level work uses `project: "."` and scopes that exclude detected projects and Git submodules.

Write the product specification on the feature. Create an integration task per Git root and one child task ticket per implementation slice under the same feature. Bind the run to the integration task. Use `ticket_create` with its `run_id`, the feature `parent_id` and a stable `task_key` to create or reuse each implementation task draft.

In each implementation task's plan, write the task checklist and one `sdd-task` JSON block with `repository`, `base_commit`, `feature_revision_id`, `project`, `write_scope`, `rule_ids`, `acceptance_ids`, and applicable `project_evidence`, `provides`, `consumes` and `depends_on`. Use numeric sibling task IDs in `depends_on`. The producer lists the `CT-...` it owns and consumers list the matching contract and dependency. Add the task's own `sdd-tdd` block with the exact native test, command, inputs and expected Red assertion.

In the integration task plan, write a checklist for verifying the feature and add one `sdd-integration` JSON block. Set `tasks` to the numeric IDs of the implementation tasks for that Git root. Include a `checks` array with a contract check, a regression check for each affected project and a feature check. Each check specifies `id`, `kind` (`contract`, `regression` or `feature`), the affected `project` for a regression, an absolute `executable`, argv in `command`, Git-root-relative `testFiles` and exact `testIds`. Use optional `cwd` for a repository-relative working directory. Finish with the normal `sdd-tdd` input for the review assignment. The final candidate must pass all planned checks.

For a contract supplied by a different Git root, use a separate provider ticket and link the consumer knowledge revision to the provider knowledge revision with `supported_by`. List each pin in `external_contracts` with `contract`, `ticket_id`, `knowledge_revision_id`, `repository`, `commit`, `provider_path`, `consumer_path` and `mode`. Use `artifact` for a tracked copy of the provider artifact or `commit` for a tracked file pinning the provider commit. Test actual contract resolution in the integrated native checks. A provider returned to TDD blocks the linked consumer at verification and delivery until the pinned commit is verified again or the consumer replans against another approved commit.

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

- Keep product-facing scope in `group` and `feature` specifications. Create linked requirement, decision or evidence records for distinct obligations, choices or artifacts when the material calls for them.
- List every distinct feature in the `group` ticket specification, then create a separate `feature` child ticket for each item in that list.
- A single `group` may have many `feature` children; split them by distinct actor intent, workflow, business outcome, or acceptance area.
- In documentation-only work, stop after recording the justified product and supporting records. Open task planning when implementation is requested.
- Keep task context in `task` ticket specifications only after implementation is requested.
- Keep implementation plans in `task` ticket `execution_plan` fields only after source exploration.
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
