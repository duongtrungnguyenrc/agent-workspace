---
name: task-execution
description: Coordinate SDD Space or external tickets from intake through delivery. Use for approved task implementation, verification and scoped delegation.
workflow: task-planning
metadata:
  capabilities: workflow-coordination, parallel-execution
---

# Task Execution

## Overview

Coordinate a task from intake through approval, implementation, verification and delivery. For a focused assignment, follow the current stage and return its evidence to the coordinator. When another workflow calls for parallel research or review, use only the [delegation reference](references/parallel-execution.md) and stay in that workflow.

## When to Use

Use this for implementation requests referring to a `group`, `feature`, `task`, or a source ticket. Execute approved `task` tickets. Use group or feature records for product scope and acceptance, and linked requirement, decision and evidence records for constraints, choices and verification evidence.

## How to Use

1. For a run ID follow the [workflow run](../use-sdd-space/references/tickets.md#workflow-run) and use the task workflows for stage guidance. Otherwise resume the assigned stage or start `task-planning` for unplanned work. Reuse current guidance. Fetch `workspace_workflow_get` only if the required stage, scope, gates or transitions are missing or stale. Follow `next` and the applicable branch.
2. Read affected project instructions, `structure.md` and `conventions.md` via `.agents/project-rules/README.md`. Create missing rules with `extract-project-characteristics`. Check the actual entry points, wiring and native tests. Cite paths and rule IDs.
3. Resolve only [capabilities](../use-sdd-space/references/context-capabilities.md) needed now. For managed planning [complete document delivery](../use-sdd-space/references/tickets.md#managed-planning-and-execution) before each write. Specify scenarios and contracts before planning. Use [Spec-Driven Development](../spec-driven-development/SKILL.md#implementation-planning) for the specification and task plans. Record **branch and full SHA per repository**, ordered steps, dependencies, acceptance IDs and expected tests. Clarify blocking decisions.
4. After the applicable SDD gate, follow `task-implementation` within the approved base and scope. [Compare the checkout](references/git-workflow.md#planning-revision) on start, resume and checkout changes. Propose revisions for material drift and recheck the applicable gate.
5. Use [parallel execution](references/parallel-execution.md) for authorized delegation. Keep ownership, integration, progress and gates with the coordinator. Load [TDD](../test-driven-development/SKILL.md) for the implementation and verification stages and log each step.

## How to Verify

Verify the integrated candidate, then run [agent review](../review-worktree/SKILL.md). Fix findings and repeat both checks before entering Deliver or requesting ticket-only local review.

## Do and Don’t

For a bound run, let the engine publish and close the verified candidate under workspace policy. For ticket-only work, require matching local review. Resume approved tasks without replaying planning.
