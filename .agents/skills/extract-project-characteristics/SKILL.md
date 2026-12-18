---
name: extract-project-characteristics
description: Extract and persist mandatory code structure and engineering conventions for each source project in Markdown, then register them for planning, implementation and review.
---

# Extract Project Characteristics

## Overview

Maintain a durable, evidence-backed project rule set in the workspace. These files guide where code belongs, how components are organized and which conventions every subsequent change must follow.

## When to Use

Run on explicit requests to extract or refresh project structure and conventions. During task planning, bootstrap missing rule sets for affected projects and refresh relevant stale evidence. Implementation consumes the registered files in the actual checkout.

## How to Use

1. Resolve the workspace root and discover actual projects under `source/` from Git roots, manifests and build boundaries. With no requested subset, scan all source projects. Exclude generated outputs, dependencies and `source/.worktrees/` from discovery. For a ticket worktree, resolve the original repository using [Prepare Git Worktrees](../prepare-git-worktrees/SKILL.md). Use its original path relative to `source/` as the project key, such as `backend` or `apps/web`. For workspace maintenance, follow the workspace's own contributor instructions.
2. Inspect each selected project's current source, applicable instructions, workspace/build manifests, CI, tests and representative implementation paths. Map nested units with separate responsibilities, public entry points and dependencies. Trace representative flows, compare repeated implementation patterns, and identify exceptions and conflicts.
3. Persist the results using the [project rule file layouts](references/project-profile.md). Write two Markdown files for every selected project to the workspace, at `.agents/project-rules/<project-key>/structure.md` and `conventions.md`. Create or update `.agents/project-rules/README.md` as the index with explicit links to both files for each registered project. Do this by default on extraction, including standalone runs. Preserve unrelated projects and existing approved rules; reconcile changes against the source and applicable decisions. Record the source checkout, revision, relevant dirty changes, and inspection date.
4. Turn documented and enforced requirements and consistent, compatible observed patterns into actionable mandatory rules with stable IDs, scope, evidence and exceptions. Keep conflicting or insufficiently supported patterns as open items. A proposed architecture or rule that changes existing behavior or established requirements requires the normal project decision process.
5. Ensure workspace `AGENTS.md` links to the index and requires the applicable rule files before planning, setup, implementation and review. Update existing instructions or links when needed, preserving their other project-specific guidance. Report the file paths and material gaps after writing them.

For planning, read the registered files for each affected project. If absent, run extraction and register the files before drafting the specification and execution plan. Cite the file paths, relevant rule IDs, and inspected revision in the specification. Derive proposed component placement and native test paths from those rules.

For implementation, resolve the original project key, read both files before setup or coding, and compare the rule evidence with the actual checkout. If files are absent, extract them first. If an applicable rule or approved plan conflicts materially with the actual checkout, resolve it through planning or clarification. Refresh the rule set when explicitly requested or during planning when evidence changes. Preserve the rules used for the approved task until a change is agreed.

## How to Verify

Check that the index links resolve and that each project has both files. Check rule IDs, evidence paths, scope and exceptions against actual source. Verify that the workspace instructions and implementing workflows require reading the files. Compare changed files, interfaces, tests and commands against the recorded rules before review; record any authorized deviation by rule ID.

## Do and Don’t

Keep the persisted rules under workspace ownership so all linked worktrees use the same files. Apply the rules to the project scope they describe. Keep production code and existing project decisions intact during extraction. Follow established approval gates for material changes.
