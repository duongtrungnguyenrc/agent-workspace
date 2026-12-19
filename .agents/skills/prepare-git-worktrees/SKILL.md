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

Before editing a subproject under the SDD Space workspace's `source/`, resolve the actual SDD implementation ticket (`SDD-<id>`) and the Git root of each affected subproject. Use `git -C "$project_path" rev-parse --show-toplevel` and confirm the root is an independent Git checkout under `source/`. If Git resolves to the workspace root, use the general workflow for the workspace repository. If the task lacks a ticket, resolve it through the SDD ticket workflow before creating a source worktree.

Use one worktree per affected repository at `source/.worktrees/<ticket-id>/<repo-relative-path>`, where `<repo-relative-path>` is the original project checkout's path relative to `source/`. When resuming from a checkout beneath `source/.worktrees/`, resolve the original project from the ticket plan. For example, ticket `SDD-42` touching `source/backend` and `source/apps/web` uses `source/.worktrees/SDD-42/backend` and `source/.worktrees/SDD-42/apps/web`. Follow the implementation workflow for the branch name and base ref.

From the workspace root, use the workspace command to create or resume ticket worktrees in one operation:

```bash
pnpm sdd:worktree --ticket SDD-42 --branch feat/sdd-42-login \
  --source-branch <workflow-base-branch> source/backend source/apps/web
```

Specify `--source-commit <commit>` to pin a revision. If both source ref options are supplied, the commit must be reachable from the source branch. Run separate commands when projects need different branches or revisions. Use `pnpm sdd:worktree --help` for the available parameters.

The command validates all projects before creating worktrees, checks repository identity, verifies ignored destinations, and reuses compatible worktrees and ticket branches. It uses local refs. If creation fails partway, rerun the same command after resolving the error to resume completed worktrees. If creation is blocked, keep edits out of the source checkout. Use a native worktree tool instead when it supports the required repository, ticket path, branch, and base.

Run project setup and baseline checks (Steps 2 and 3) from each ticket worktree, then implement there. For parallel assignments, the coordinator prepares the required ticket worktrees first and assigns each agent its checkout and write scope. Keep the ticket worktree under coordinator ownership. Use separate disposable verification worktrees and indexes from the pinned base for concurrent same-repository TDD checkpoints, and isolated test resources where shared mutable state would interfere. If isolation is unavailable, sequence the affected work. Coordinate delivery Git index and branch changes centrally; agents verify in their assigned checkouts and return evidence.

### Step 0: Detect Existing Isolation for Other Repositories

**Before creating anything, check if you are already in an isolated workspace.**

```bash
GIT_DIR=$(cd "$(git rev-parse --git-dir)" 2>/dev/null && pwd -P)
GIT_COMMON=$(cd "$(git rev-parse --git-common-dir)" 2>/dev/null && pwd -P)
BRANCH=$(git branch --show-current)
START_HEAD=$(git rev-parse --verify HEAD 2>/dev/null || echo unborn)
printf 'GIT_DIR=%s\nGIT_COMMON=%s\nBRANCH=%s\nSTART_HEAD=%s\n' "$GIT_DIR" "$GIT_COMMON" "$BRANCH" "$START_HEAD"
```

Keep the printed `START_HEAD` (`<START_HEAD>`) visible in case a native tool creates a new worktree in Step 1a.

**Submodule guard:** Before concluding "already in a worktree," verify you are not in a submodule:

```bash
# If this returns a path, you're in a submodule, not a worktree — treat as normal repo
git rev-parse --show-superproject-working-tree 2>/dev/null
```

**If `GIT_DIR != GIT_COMMON` (and not a submodule):** You are already in a linked worktree. Skip to Step 2 (Project Setup). Do NOT create another worktree.

Report with branch state:

- On a branch: "Already in isolated workspace at `<path>` on branch `<name>`."
- Detached HEAD: "Already in isolated workspace at `<path>` (detached HEAD, externally managed). Branch creation needed at finish time."

**If `GIT_DIR == GIT_COMMON` (or in a submodule):** You are in a normal repo checkout.

Has the user already indicated their worktree preference in your instructions? If not, ask for consent before creating a worktree:

> "Would you like me to set up an isolated worktree? It protects your current branch from changes."

Honor any existing declared preference without asking. If the user declines consent, work in place and skip to Step 2.

### Step 1: Create Isolated Workspace

**You have two mechanisms. Try them in this order.**

#### 1a. Native Worktree Tools (preferred)

The user has asked for an isolated workspace (Step 0 consent). Do you already have a way to create a worktree? It might be a tool with a name like `EnterWorktree` or `create_worktree`, a `/worktree` command, or a `--worktree` flag. If you do, use it (passing `<START_HEAD>` if the tool accepts a base ref or revision), then verify the base commit before Step 2.

Native tools handle directory placement, branch creation, and cleanup automatically. Using `git worktree add` when you have a native tool creates phantom state your harness can't see or manage.

**Work in the new worktree.** Some tools move your session into it (`EnterWorktree` does); others (`create_worktree`) leave you in your current checkout and return the new path. Run the base check below, Step 2, Step 3, and all of the work in that new worktree path, not in the checkout you started from.

**Verify the base commit before Step 2.** Skip this check if `<START_HEAD>` is `unborn`. A native tool may start the new worktree from the remote default branch instead of `<START_HEAD>`, leaving behind unpushed local commits such as a just-written plan. Run this in the new worktree:

```bash
if [ "$(git rev-parse HEAD)" != "<START_HEAD>" ]; then
    if git merge-base --is-ancestor HEAD "<START_HEAD>"; then
        git merge --ff-only "<START_HEAD>"
    elif ! git merge-base --is-ancestor "<START_HEAD>" HEAD; then
        echo "DIVERGED: worktree=$(git rev-parse --short HEAD) start=<START_HEAD>"
    fi
fi
```

If it prints `DIVERGED:` (or `git merge --ff-only` fails), stop and ask your human partner which commit to build on before resetting anything. Otherwise continue to Step 2.

Only proceed to Step 1b if you have no native worktree tool available.

#### 1b. Git Worktree Fallback

**Only use this if Step 1a does not apply** — you have no native worktree tool available. Create a worktree manually using git.

##### Directory Selection

Follow this priority order. Explicit user preference always beats observed filesystem state.

1. **Check your instructions for a declared worktree directory preference.** If the user has already specified one, use it without asking.

2. **Check for an existing project-local worktree directory:**

   ```bash
   ls -d .worktrees 2>/dev/null     # Preferred (hidden)
   ls -d worktrees 2>/dev/null      # Alternative
   ```

   If found, use it. If both exist, `.worktrees` wins.

3. **If there is no other guidance available**, default to `.worktrees/` at the project root.

##### Safety Verification (project-local directories only)

Skip this check if the selected directory is outside the repository (for example, an external path declared in your instructions — `git check-ignore` exits 128 outside the repository).

**MUST verify a project-local directory is ignored before creating the worktree** (substitute the project-local directory selected above, e.g. `.worktrees`):

```bash
git check-ignore -q "<project-local-worktree-dir>/"
```

**If not ignored (exit 1):** Select an appropriate ignored or external location, or include the ignore change in the approved scope and follow the local-review gate before committing.

**Why critical:** Prevents accidentally committing worktree contents to repository.

##### Create the Worktree

```bash
# Determine path based on chosen location
worktree_path="$LOCATION/$BRANCH_NAME"

git worktree add "$worktree_path" -b "$BRANCH_NAME"
cd "$worktree_path"
```

**Sandbox fallback:** If `git worktree add` fails with a permission error (sandbox denial), tell the user the sandbox blocked worktree creation and you're working in the current directory instead. Then run setup and baseline tests in place.

### Step 2: Project Setup

For a source project, read the original project's `structure.md` and `conventions.md` through `.agents/project-rules/README.md` before setup. Use [Extract Project Characteristics](../extract-project-characteristics/SKILL.md) to create missing documents. Verify the documented setup command against the actual checkout's manifests and lockfiles, and run it with the project's package manager and dependency constraints. For the SDD Space workspace, use `pnpm install --frozen-lockfile`.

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

### Quick Reference for Other Repositories

| Situation                      | Action                                                    |
| ------------------------------ | --------------------------------------------------------- |
| Already in linked worktree     | Skip creation (Step 0)                                    |
| In a submodule                 | Treat as normal repo (Step 0 guard)                       |
| Native worktree tool available | Use it (Step 1a)                                          |
| No native tool                 | Git worktree fallback (Step 1b)                           |
| `.worktrees/` exists           | Use it (verify ignored)                                   |
| `worktrees/` exists            | Use it (verify ignored)                                   |
| Both exist                     | Use `.worktrees/`                                         |
| Neither exists                 | Check instruction file, then default `.worktrees/`        |
| Directory not ignored          | Add to .gitignore + commit                                |
| Permission error on create     | Sandbox fallback, work in place                           |
| Tests fail during baseline     | Report failures + ask                                     |
| No package.json/Cargo.toml     | Skip dependency install                                   |
| Plan touches multiple repos    | Create a matching worktree in each repo, same branch name |

### Common Rationalizations

| Excuse                                                         | Reality                                                                                                                                                                  |
| -------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| "I'm obviously not in a worktree — no need to check"           | Run Step 0. Harness-created isolation and submodules both fool eyeballing; the detection commands settle it.                                                             |
| "`git worktree add` is quicker than hunting for a native tool" | A native tool (e.g. `EnterWorktree`) owns placement, branching, and cleanup. Bypassing it is the #1 mistake — it creates phantom state your harness can't see or manage. |
| "The worktree directory is surely ignored already"             | Run `git check-ignore`. An unignored worktree directory commits the whole tree into the repo.                                                                            |
| "Any directory name works"                                     | Explicit instructions beat an existing project-local directory, which beats the `.worktrees/` default.                                                                   |
| "The workspace is fresh — baseline tests can wait"             | A dirty baseline makes every later failure ambiguous. Run the tests now; proceeding past failures is your human partner's call.                                          |
