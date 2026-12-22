---
name: implement-tickets
description: Turn SDD Space or external source tickets into approval-ready task tickets, then implement approved SDD Space tasks.
workflow: task-planning
metadata:
  capabilities: workflow-coordination
---

# Implement Tickets

## Overview

Carry a source ticket from planning and approval through implementation and delivery.

## When to Use

Use this when the user asks to implement a SDD Space `group`, `feature`, `task`, or one or more external source tickets.

## How to Use

Call `workspace_workflow_get` with `name: "task-planning"`.

The work is two documents. `task-planning` reads the request, explores the code, and produces the specification and execution plan the user approves. It hands the approved task to `task-implementation`, which prepares the workspace, implements, verifies, passes local review, and delivers. For a request that needs planning, start at planning. For an assigned approved task, inspect its current workflow stage and resume there, preserving its approved revision.

Read the document before writing a specification or an execution plan, and follow it stage by stage: start at its `start` stage, follow each stage's `next`, and at a branch pick the condition that matches. Gates decide where you stop, and they apply across the pair, so a task on `task-planning` still cannot be committed before the local review that lives in `task-implementation`. Call `workspace_config_get({})` to get the authoritative `config.baseBranch` and `config.sources`; use these instead of fixed branch names or source paths. Stages link to the references they need. Use the workflows maintained by the team on the SDD Space Workflows page as the source for execution steps.

Resolve the project's `requirement-source`, `project-knowledge`, `project-memory`, and `code-exploration` capabilities where the workflow requests them. [Context capabilities](../use-sdd-space/references/context-capabilities.md) defines selection, evidence, and fallbacks. Use [Analyze Evidence](../analyze-evidence/SKILL.md) to reconcile the sources and [Clarify Decisions](../clarify-decisions/SKILL.md) for unresolved decisions that materially affect the plan.

Read each affected source project's mandatory `structure.md` and `conventions.md` through the workspace index `.agents/project-rules/README.md` before implementation. Use [Extract Project Characteristics](../extract-project-characteristics/SKILL.md) to create missing rules during planning or checkout. Use the documented feature implementation or maintenance entry point to find the closest working example, required wiring, affected consumers and native tests. Cite rule IDs and the concrete source/test paths in the plan and verify compliance against the final diff.

Use [Delegate Parallel Tasks](../delegate-parallel-tasks/SKILL.md) at the workflow's exploration, implementation and verification stages when independent work packages exist and delegation is authorized. Record dependencies and ownership in the plan; give agents the project rules, acceptance IDs and evidence requirements. The coordinating agent integrates their results and owns ticket state and review gates.

This skill carries the lookup material the workflow points at: [references/git-workflow.md](references/git-workflow.md) for branch naming, commit and PR contents, the local review gate and the review stance; [references/react-ui-implementation.md](references/react-ui-implementation.md) for approved React UI work; and [references/react-reusable-components.md](references/react-reusable-components.md) when a task creates, extracts, or materially refactors reusable components. Read one only when a stage asks for it.

## How to Verify

Check the implementation against the approved specification. After verification run [Review Worktree](../review-worktree/SKILL.md). Fix in-scope findings, then repeat verification and agent review on the integrated candidate. Request local user review after the loop passes. Git delivery follows user confirmation of that candidate.

## Do and Don’t

Start with planning and stay within the approved base branch and implementation scope. Honor each gate and load references when the workflow asks for them.
