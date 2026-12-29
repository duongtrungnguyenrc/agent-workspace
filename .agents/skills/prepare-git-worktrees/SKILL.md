---
name: prepare-git-worktrees
description: Set up isolated Git worktrees for implementation plans, including ticket-specific worktrees for SDD Space subprojects under source/.
metadata:
  capabilities: workspace-isolation
---

# Prepare Git Worktrees

## Overview

Ensure work happens in an isolated workspace. For SDD Space source subprojects, follow the ticket worktree procedure below before applying the general workflow.

**Core principle:** Detect existing isolation first. Then use native tools. Then fall back to git. Never fight the harness.

**Announce at start:** "I'm using the prepare-git-worktrees skill to set up an isolated workspace."

## When to Use

Use this before implementation that needs isolation, including ticketed work on Git subprojects under the workspace’s `source/` directory.

## How to Use

### SDD Space source subprojects

For a bound run, read `workflow_run_get` after the SDD transition. Use the returned `artifact.payload.worktree` checkout, repository, branch and base commit. Verify identity and ancestry, then continue at Step 2. For a child use its assigned checkout. If provisioning failed, resolve the cause and retry the transition with the same command ID. Avoid creating a competing branch or worktree.

For ticket-only work, before editing a subproject under the SDD Space workspace's `source/`, resolve the actual SDD implementation ticket (`SDD-<id>`) and the Git root of each affected subproject. Use `git -C "$project_path" rev-parse --show-toplevel` and confirm the root is an independent Git checkout under `source/`. If Git resolves to the workspace root, use the general workflow for the workspace repository. If the task lacks a ticket, resolve it through the SDD ticket workflow before creating a source worktree.

Use one worktree per affected repository at `source/.worktrees/<ticket-id>/<repo-relative-path>`, where `<repo-relative-path>` is the original project checkout's path relative to `source/`. When resuming from a checkout beneath `source/.worktrees/`, resolve the original project from the ticket plan. For example, ticket `SDD-42` touching `source/backend` and `source/apps/web` uses `source/.worktrees/SDD-42/backend` and `source/.worktrees/SDD-42/apps/web`. Follow the implementation workflow for the branch name and base ref.

Check the workspace package scripts. Where `sdd:worktree` is provided, use it from the workspace root. The compiled release omits that contributor helper. Otherwise use a project or native tool that verifies the same repository, ticket path, branch and base. If unavailable, follow [the Git procedure](#git-for-a-ticket-checkout).

```bash
pnpm sdd:worktree --ticket SDD-42 --branch feat/sdd-42-login \
  --source-branch <workflow-base-branch> source/backend source/apps/web
```

Specify `--source-commit <commit>` to pin a revision. If both source ref options are supplied, the commit must be reachable from the source branch. Run separate commands when projects need different branches or revisions. Use `pnpm sdd:worktree --help` for the available parameters.

The command validates all projects before creating worktrees, checks repository identity, verifies ignored destinations, and reuses compatible worktrees and ticket branches. It uses local refs. If creation fails partway, rerun the same command after resolving the error to resume completed worktrees. If creation is blocked, keep edits out of the source checkout. Use a native worktree tool instead when it supports the required repository, ticket path, branch, and base.

Run project setup and baseline checks (Steps 2 and 3) from each ticket worktree, then implement there. For parallel assignments, the coordinator prepares the required ticket worktrees first and assigns each agent its checkout and write scope. Keep the ticket worktree under coordinator ownership. Use separate disposable verification worktrees and indexes from the pinned base for concurrent same-repository TDD checkpoints, and isolated test resources where shared mutable state would interfere. If isolation is unavailable, sequence the affected work. Coordinate delivery Git index and branch changes centrally; agents verify in their assigned checkouts and return evidence.

### Git for a ticket checkout

Example for one independent project when no compatible helper exists. Resolve the actual base from the approved workflow. Verify the destination is ignored if inside a Git workspace. Inspect `git worktree list --porcelain` from the project first. Reuse an existing checkout only after confirming repository, branch and base ancestry. Stop on mismatches.

```bash
git -C source/backend worktree add -b feat/sdd-42-login "$PWD/source/.worktrees/SDD-42/backend" "$base"
```

Use this only for a fresh branch and destination after setting `base` to the verified local ref. Never force, reset or overwrite existing work.

### Other repositories

Only for repositories outside the ticket procedure, use [isolation and Git fallback](references/other-repositories.md). Detect an existing linked worktree first. Verify its base and preserve user changes.

### Step 2: Project Setup

For a source project, read the original project's `structure.md` and `conventions.md` through `.agents/project-rules/README.md` before setup. Use [Extract Project Characteristics](../extract-project-characteristics/SKILL.md) to create missing documents. Verify the documented setup command against the actual checkout's manifests and lockfiles, and run it with the project's package manager and dependency constraints. Use `pnpm install --frozen-lockfile` only for the SDD Space development repository.

## How to Verify

### Step 3: Verify Clean Baseline

Run the affected project's documented baseline and native test commands from its checkout. Record commands and known failures for the implementation workflow.

**If tests fail:** Report failures, ask whether to proceed or investigate.

**If tests pass:** Report ready.

### Report

```
Worktree ready at <full-path>
Tests passing (<N> tests, 0 failures)
Ready to implement <feature-name>
```

## Do and Don’t

For SDD Space source subprojects, use the ticket worktree procedure above. If creation is blocked, preserve the source checkout and resolve the blocker before editing.
