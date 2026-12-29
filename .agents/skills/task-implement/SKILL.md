---
name: task-implement
description: Turn SDD Space or external source tickets into approval-ready task tickets, then implement approved SDD Space tasks.
workflow: task-planning
metadata:
  capabilities: workflow-coordination
---

# Task Implement

## Overview

Carry a source ticket from planning and approval through implementation and delivery.

## When to Use

Use this when the user asks to implement a SDD Space `group`, `feature`, `task`, or one or more external source tickets.

## How to Use

1. For a run ID follow the [workflow run](../use-sdd-space/references/tickets.md#workflow-run) and use the task workflows for stage guidance. Otherwise resume the assigned stage or start `task-planning` for unplanned work. Reuse current guidance. Fetch `workspace_workflow_get` only if the required stage, scope, gates or transitions are missing or stale. Follow `next` and the applicable branch.
2. Read affected project instructions, `structure.md` and `conventions.md` via `.agents/project-rules/README.md`. Create missing rules with `extract-project-characteristics`. Check the actual entry points, wiring and native tests. Cite paths and rule IDs.
3. Resolve only [capabilities](../use-sdd-space/references/context-capabilities.md) needed now. For managed planning [complete document delivery](../use-sdd-space/references/tickets.md#managed-planning-and-execution) before each write. Specify scenarios and contracts before planning. Follow the [current task plan structure](../write-product-specs/references/ticket-templates.md#task-execution-plan). Record **branch and full SHA per repository**, ordered steps, dependencies, acceptance IDs and expected tests. Clarify blocking decisions.
4. After the applicable SDD gate, follow `task-implementation` within the approved base and scope. [Compare the checkout](references/git-workflow.md#planning-revision) on start, resume and checkout changes. Propose revisions for material drift and recheck the applicable gate.
5. Use `parallel-execution` only for authorized independent work. Keep ownership, integration, progress and gates with the coordinator. Run [native TDD](references/test-driven-implementation.md) and log each step.

## How to Verify

Verify the integrated candidate, then run [agent review](../review-worktree/SKILL.md). Fix findings and repeat both checks before entering Deliver or requesting ticket-only local review.

## Do and Don’t

For a bound run, let the engine publish and close the verified candidate under workspace policy. For ticket-only work, require matching local review. Resume approved tasks without replaying planning.
