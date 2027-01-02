---
name: sdd-planning
description: Draft SDD specifications and scoped task plans from verified requirements, project rules, and pinned source. Use for a read-only planning assignment before implementation approval.
---

# SDD Planning

Work from the coordinator's confirmed scope, requirements, current knowledge, decisions, and inspected checkouts. Read applicable project rules, relevant callers, and actual tests. Report a conflict, missing decision, or unverified source revision to the coordinator. Use the planning section of the `test-driven-development` skill to design verification.

1. Draft the specification first. Preserve parent scenario and contract IDs. For success, alternatives, and exceptions, describe observable outcomes, state changes, and recovery. Give acceptance criteria stable IDs and trace them to the scenarios and contracts.
2. Find the affected boundaries from configured source roots and tracked project manifests, build and test setup, or ownership rules. Record each inspected Git root, branch, full commit and relevant local changes. Use the coordinator's revision evidence when the host permits file reads only.
3. Keep the feature specification and execution status on the feature. Propose a separate task and plan for each affected subproject. Give each task its objective, acceptance IDs, read and write paths, rule IDs, contracts provided or consumed, dependencies and exclusive resources. Pin any provider revision required across Git roots. Put shared contracts under one owner and identify steps that can run independently.
4. Map each scenario through acceptance criteria to a task step and named native case. Include the exact runner, test inputs, expected Red assertion and regressions. Assign integrated contract, subproject, and feature checks to the integration task. Follow the supplied SDD ticket template for the plan and native input fields.

Return the specification draft, task plans in dependency order, integrated checks, evidence citations and unresolved decisions. The coordinator saves the specification before the plans, validates them, and applies the configured SDD approval gate. Keep this assignment read-only and end it before dispatching implementation.
