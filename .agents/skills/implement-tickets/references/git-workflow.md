# Git Workflow

Git and delivery mechanics for implementation work: how branches are named, what a commit and a PR must contain, and what the local review gate means.

This file does not define the order of the work. The stages, the gates, and where the work stops for review come from the workflow the task runs (`workspace_workflow_get`). When a stage's instructions and this file disagree about sequence, the workflow wins; this file still governs naming, contents, and Git safety.

## Core Rules

- Do not modify implementation code on the workflow's base branch, `main`, or any other protected branch.
- Do not overwrite, reset, or revert user changes unless the user explicitly asks for that destructive operation.
- Inspect the worktree with `git status --short --branch` before changing branches.
- Keep unrelated local changes intact. Ask the user only when those changes block checkout, verification, or committing the task.
- Call `workspace_config_get({})` and take the base branch from `config.baseBranch`. If that branch is missing, or the repository clearly integrates somewhere else, stop and ask before choosing another base.
- Commit only files that belong to the task. Avoid a broad `git add .` unless the task intentionally changed everything visible.
- Use the project's configured delivery capability or authorized forge tools for PR creation. Check authentication and repository scope before writing.

## Branch Naming

Husky/conventional-compatible prefixes, taken from the SDD Space task `kind`:

| kind       | prefix      |
| ---------- | ----------- |
| `feature`  | `feat/`     |
| `bugfix`   | `fix/`      |
| `refactor` | `refactor/` |
| `chore`    | `chore/`    |
| `docs`     | `docs/`     |
| `test`     | `test/`     |

Set the kind on the ticket first when it is missing (`ticket_update` with `id` and `kind`).

- Without a source ticket: `<prefix>/sdd-<task-ticket-id>-<short-title>`
- With a source ticket: `<prefix>/<source-ticket-id>-sdd-<task-ticket-id>-<short-title>`, for example `fix/REQ-123-sdd-42-login-timeout`. With several source tickets, use the primary id in the branch and keep the full set in the PR body and the SDD Space source snapshot.

If the branch already exists, inspect it rather than recreating it. Confirm it is based on the expected base, or ask whether rebasing, recreating, or continuing from it is safer.

## Local Review Gate

The local review happens before the first delivery-branch commit. Authorized disposable Git checkpoints required by managed TDD are retained solely as verification evidence; they use isolated verification checkouts. SDD Space enforces the delivery gate: `ticket_add_commit` and `ticket_pr` refuse a task whose `local_review` is not `confirmed` or `skipped`.

- The review request follows the [agent worktree review and fix loop](../../review-worktree/SKILL.md). Include its findings and dispositions, the changed files, the verification commands and results, and the local URL or command the user can use to try the reviewed candidate.
- `requested` means the agent has stopped. Do not run `git commit`, `git push`, or the delivery provider while a task sits there.
- The user answers in the UI or with `local-review <id> --status confirmed --actor user`. On `changes_requested`, address the notes, verify again, and request the review again.
- A specification or execution-plan change re-arms the gate: `local_review` returns to `pending` so the work that follows gets its own review, even when the task already has commits. Only a `closed` or `cancelled` ticket is left alone.
- Skipping is not an agent workflow option. Only the human can authorize and record a skip through the existing CLI or UI, with a reason on the ticket.
- A rejected `ticket_add_commit` means the gate was bypassed: stop and request the review instead of pushing.

## Commit Contents

```bash
git status --short
git diff -- <relevant-paths>
git add <relevant-paths>
git commit -m "<type>: <summary>"
git rev-parse HEAD
```

- One concise conventional message that references the ticket when there is one.
- Record every commit with `ticket_add_commit` using `id`, `commit_hash`, `url`, `branch`, and `message`. Pass the canonical web URL when a remote exists so ticket detail links straight to it; the UI may derive commit links from a supported PR URL.
- Never create an empty commit after verification finds nothing to change, unless the user asked for one.

## Pull Request Contents

Verify readiness, then push and open the PR against the configured `config.baseBranch`:

Resolve the project's `delivery` capability and verify its repository, credentials, configured base branch, and task branch. Push using the configured remote and create the PR through the selected provider's documented tools. Return the PR identifier, URL, and observed state to the calling workflow.

The PR body includes:

- The SDD Space ticket code and title, when there is one.
- The source ticket system, id, and URL for externally sourced work.
- A summary of the changes.
- The verification commands and their results.
- Known risks, migrations, rollout notes, and follow-up work.

If the delivery provider is unavailable, unauthenticated, or cannot reach the target repository, report the blocker and give the user the branch, commit, and information needed to continue.

## PR Review

When asked to review a PR, or the agent's own changes before a PR:

- Take a code-review stance: findings first, ordered by severity, with file and line references.
- Inspect only the relevant diff unless the review needs broader context.
- Check correctness, behavior regressions, security and privacy risk, data migrations, missing tests, and user-facing UX issues.
- If nothing is wrong, say so plainly and name the verification gaps that remain.

Do not close a SDD Space task because a PR exists. Close it only after merge or explicit user acceptance.
