---
name: extract-project-characteristics
description: Extract and persist mandatory source-project structure, engineering conventions and concrete implementation and maintenance guidance for planning, coding and review.
---

# Extract Project Characteristics

## Overview

Maintain a durable project rule set that lets an agent find the correct implementation boundary, representative source, extension points, compatibility requirements and native verification quickly.

## When to Use

Run on explicit extraction or refresh requests, and during planning when an affected project has missing or stale rules or lacks guidance for the task. Implementation consumes the registered files in the actual checkout.

## How to Use

1. Call `workspace_config_get({})` and use the configured `sources` directory roots instead of assuming a fixed source layout. Resolve the workspace root and discover actual projects under those roots using Git roots, manifests and build boundaries. With no requested subset, scan all source projects. Exclude generated outputs, dependency directories and worktree directories (such as `.worktrees/`) from discovery. Resolve linked worktrees to their original repository using [Prepare Git Worktrees](../prepare-git-worktrees/SKILL.md). Use the original path relative to a configured source root as the project key. For workspace maintenance, follow the workspace's own contributor instructions.
2. Inspect instructions, manifests, build and CI configuration, source, and native tests. For each meaningful unit, follow representative implemented features end to end from the public entry point through registration, validation, behavior, integration or persistence, and verification. Inspect callers, exports and tests to establish ownership and extension points. Compare actual examples to determine patterns and exceptions. Use [the extraction checklist](references/extraction-checklist.md) to cover relevant engineering boundaries and both implementation and maintenance tasks.
   When several projects or independently explorable units are in scope, use [Delegate Parallel Tasks](../delegate-parallel-tasks/SKILL.md) for read-only source inspection when authorized and available. Ask each agent for source-linked facts, scope, revision, conventions, representative entry points and native tests. Reconcile cross-project rules, assign stable IDs and write the files and index in the coordinating agent.
3. Persist the [project rule files](references/project-profile.md) at `.agents/project-rules/<project-key>/structure.md` and `conventions.md`. Create or update `.agents/project-rules/README.md` with explicit links for each registered project. Both documents must begin with a concise navigation section and link to real source examples and tests. Record the inspected checkout, revision, relevant dirty changes and date. Preserve unrelated projects, approved rules and stable rule IDs when refreshing.
4. Express documented and enforced requirements and consistent compatible observed patterns as actionable mandatory rules with scope, evidence and exceptions. For each rule, show what a change must do and how to verify it. Treat discrepancies and insufficient evidence as open items. Route proposed architecture or behavioral changes through project decisions.
5. Ensure workspace `AGENTS.md` references the index and the requirement to read both files before planning, setup, implementation and review. Preserve existing project-specific guidance. Report the output paths and material gaps.

### Consume the rule files

For planning, read both files for every affected project and use their task entry points. If existing files lack a relevant entry point, refresh the affected unit and preserve unrelated content and rule IDs. Identify whether the task adds a feature or changes existing behavior. For feature work, locate the closest working example, list the owned components, registration points, contracts and tests together. For maintenance, trace the affected entry point to its callers, state, dependencies and existing tests, identify the failure or invariant to preserve, and check compatibility. Apply both approaches to a mixed task. Cite the applicable rule IDs and inspected revision in the specification and execution plan.

For implementation, read both files before setup or coding, including direct resumes. Open the referenced precedent and affected source/test files in the actual checkout and verify that the recorded guidance still applies. If files are absent, extract them first. If an applicable rule or approved plan conflicts materially with the checkout, resolve it through planning or clarification. Preserve the rules used for the approved task until a change is agreed.

## How to Verify

Check the index links, rule IDs, source paths, scope and exceptions. For each documented feature or maintenance entry point, confirm that its referenced code, registration and native test or verification command are reachable in the inspected checkout. The files should let another agent select real files to read and a focused test to run without rediscovering the architecture. During review, compare the diff and verification against the applicable rules and record authorized deviations by rule ID.

## Do and Don’t

Use workspace-owned rules across linked worktrees. Derive project-specific instructions from evidence and preserve existing decisions. Follow established approval gates for material changes. Keep extraction focused on maintained source and the implementation rules an agent needs.
