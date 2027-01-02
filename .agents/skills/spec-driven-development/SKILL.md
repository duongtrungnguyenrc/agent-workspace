---
name: spec-driven-development
description: Write product specifications or plan SDD tasks from confirmed requirements, project rules and pinned source. Use for product documentation, implementation planning and read-only planner assignments.
workflow: documentation
metadata:
  capabilities: specification-authoring
---

# Spec-Driven Development

Choose the route from the current assignment. Before proposing or creating a record, classify its purpose, explicit type and parent using [Choose the ticket type](references/ticket-templates.md#choose-the-ticket-type). Use the [ticket templates](references/ticket-templates.md) for specification shapes, scenario coverage and execution plans. The [order submission example](references/order-submission-plan.md) shows how to connect contracts to native tests.

## Product documentation

For supplied product material, follow the `documentation` workflow. Classify a story as a group and a use case as a feature. Record a separately traceable obligation, settled choice or artifact under the appropriate requirement, decision or evidence type. Read back the tickets and check their parent links, purposes, observable outcomes and acceptance criteria. For discovery from existing code, use `map-product-features` in `codebase-bootstrap`. Keep the current stage when another workflow calls this skill.

## Implementation planning

Work from the coordinator's confirmed scope, requirements, current knowledge, decisions, and inspected checkouts. Read applicable project rules, relevant callers, and actual tests. Report a conflict, missing decision, or unverified source revision to the coordinator. Use [TDD verification design](../test-driven-development/SKILL.md#design-verification) to plan the checks.

1. Draft the specification first. Preserve parent scenario and contract IDs. For success, alternatives, and exceptions, describe observable outcomes, state changes, and recovery. Give acceptance criteria stable IDs and trace them to the scenarios and contracts.
2. Find the affected boundaries from configured source roots and tracked project manifests, build and test setup, or ownership rules. Record each inspected Git root, branch, full commit and relevant local changes. Use the coordinator's revision evidence when the host permits file reads only.
3. Keep product scope, acceptance and verification expectations on the feature. Propose independently reviewable implementation tasks under it. Keep execution plans on the tasks, including the integration task when the feature spans subprojects. Give each task its objective, acceptance IDs, read and write paths, rule IDs, contracts provided or consumed, dependencies and exclusive resources. Pin any provider revision required across Git roots. Put shared contracts under one owner and identify steps that can run independently.
4. Map each scenario through acceptance criteria to a task step and named native case. Include the exact runner, test inputs, expected Red assertion and regressions. Assign integrated contract, subproject, and feature checks to the integration task. Follow the [execution plan structure](references/ticket-templates.md#task-execution-plan) and the [subproject fields](references/ticket-templates.md#subproject-task-plans).

Return the specification draft, task plans in dependency order, integrated checks, evidence citations and unresolved decisions.

## Handoff

A delegated planner stays read-only and stops after returning drafts. For a bound run the coordinator follows the SDD phase in `use-sdd-space`. Check the current context and conflicts before each write, save the specification before the plans, read them back and run `workflow_plan_validate`. Apply the configured approval gate. For ticket-only work request approval of each task plan. Hand approved tasks to `task-execution` with the pinned revision, scope and verification inputs.
