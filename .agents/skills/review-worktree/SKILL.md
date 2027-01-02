---
name: review-worktree
description: Review an SDD Space worktree end to end against approved behavior, project structure, conventions and test evidence. Use before local user review or for an explicit worktree source review.
---

# Review Worktree

## Overview

Review the integrated candidate through the affected product flows, and produce reproducible findings tied to the actual source and verification evidence.

## When to Use

Use at the implementation workflow's agent review stage and on explicit requests to review worktree source or changes. A standalone review is read-only unless the user asks for fixes. During implementation, the approved scope also covers corrections needed to satisfy its existing acceptance criteria.

## How to Use

1. Resolve the actual ticket worktree for every affected repository and its original project key using [Prepare Git Worktrees](../prepare-git-worktrees/SKILL.md). Verify repository, branch or detached snapshot, base and worktree status. Identify the exact candidate by HEAD and task diff, including staged, unstaged and relevant untracked files. Preserve unrelated edits. Bind verification to that candidate and record any background changes that invalidate the review.
2. Read the approved requirement, plan, acceptance IDs, applicable instructions, and both `structure.md` and `conventions.md` from the workspace rule index. Use the feature or maintenance entry points to find real precedent, component ownership and native tests. Follow [Extract Project Characteristics](../extract-project-characteristics/SKILL.md) for missing rules during approved implementation. For a standalone read-only review, inspect applicable source and instructions and report missing rule coverage.
3. Inspect the complete task diff and trace affected behavior from its public entry point through registration, validation, application logic and downstream consumers or state. Review shared contracts and dependency revisions across worktrees. Check changed behavior and regressions, applicable rule IDs, data compatibility, error and cleanup paths, and whether tests exercise the real path and prove the acceptance criteria. Prioritize reproducible issues with user or system impact. For an explicitly requested whole-worktree source review, inventory the maintained units and review their public flows and contracts across the requested scope. Record what you verified and what could not be checked.
4. Use [Parallel Execution](../task-execution/references/parallel-execution.md) for independent read-only review areas when authorized and available. Give reviewers exact checkout and candidate identity, acceptance and rule IDs, relevant paths, and test context. The coordinator validates findings, deduplicates them and checks cross-boundary behavior. Otherwise perform the review directly.
5. Return findings in impact order with file and line, triggering condition, expected and actual behavior, acceptance or rule reference, and relevant test evidence. Distinguish confirmed in-scope defects, findings that require a decision and follow-up ideas. If work is authorized, fix confirmed in-scope defects using [Test-driven Implementation](../test-driven-development/references/native-verification.md). Route material scope, behavior, contract or migration changes through the existing planning or clarification gate.

## How to Verify

For each fix, run the focused native check and the integration checks required by the workflow. Review the revised integrated candidate again. In the ticket workflow return to verification before re-review. For a bound run, return the findings and candidate to the coordinator for the Deliver transition. For a ticket without a run, request local review after passing evidence and resolution of blocking findings. If a finding cannot be resolved with available evidence, or repeating the loop stops making progress, record the blocker and keep the task at the applicable workflow stage.

## Do and Don't

Keep the coordinator responsible for integration, summary and ticket progress. Record the final checkout, base, candidate identity, reviewed behavior, findings and dispositions, commands/results and known limitations. Keep user review and Git delivery in their existing workflow stages.
