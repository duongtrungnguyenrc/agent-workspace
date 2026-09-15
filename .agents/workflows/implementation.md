---
name: implementation
description: Turn a Vibe Kanban group, feature, or source ticket into approval-ready tasks, then implement an approved task through to a reviewed pull request.
default: true
base_branch: develop
implementation_scope: source/**
start: intake
---

# Implementation

> Start at `intake` and follow each stage's `next`. A branch chooses the next stage from its conditions; `end` finishes the task.

Run this workflow when the user asks to implement a Vibe Kanban `group`, `feature`, `task`, or one or more external source tickets. Every stage runs against Vibe Kanban: read with `get <id> --json` and record what happened with `progress-log`, so the ticket stays the trace of the work. See [the vibe-kanban skill](../skills/vibe-kanban/SKILL.md) for the ticket model and CLI contract.

Holds for every stage:

- Keep code changes inside this workflow's implementation scope. Go outside it only when the approved task explicitly requires a workspace-level supporting change.
- Never create or maintain `documents/**`, `document.md`, product-doc `progress.md`, or `.agents/processes/**` files. The ticket is the record.
- Do not ask the user to confirm purely local, reversible engineering choices that do not change product behavior; record those as progress notes instead.

Stop and ask the user, whichever stage you are in, when:

- Analysis reveals materially different intents, task slices, parent links, product behaviors, data contracts, integrations, or risk profiles.
- Parent context is still missing after `smart-search` and the task cannot be safely scoped alone.
- The approved plan and the current code conflict in a way that changes product behavior or migration risk.
- A needed dependency, API contract, external service, or permission model is unclear.
- The work would expand beyond the approved task.
- The base branch is unavailable or wrong for this repository, or GitHub CLI is unavailable, unauthenticated, or has no remote when a PR is requested.

## Read the ticket and its source context

> key: `intake` · gate: `none` · next: `explore`

Read `PROJECTS.md` in the repository and any applicable project directory first, and follow it as mandatory project-specific instruction.

If the request names external source tickets instead of Vibe Kanban ids, read them through the fitting plugin (for example `github-source` for GitHub issues) or the tool the user supplies; otherwise ask the user for the content. Follow [the Source Tickets section of the vibe-kanban skill](../skills/vibe-kanban/SKILL.md) for what to store and how.

Read the requested ticket with `get <ticket-id> --json`. For a `group`, read its `feature` children; for a `feature`, read its parent `group`. Use their specifications and source snapshots as product context.

## Explore the codebase

> key: `explore` · gate: `none` · next: `plan`

Recall project memory first when a memory plugin is available, then explore the product area with CodeGraph. If the repository has no `.codegraph/` index and no exploration plugin fits, use targeted reads and record that limitation in the task `specification`.

Use `smart-search "<query>" --parent-for task --json` to find related tickets and the likely parent before deciding context is missing. Read `kind_detection` and `parent_suggestion` from its output.

Understand architecture, execution flow, dependencies, affected code, existing abstractions, side effects, and test coverage before writing any plan.

## Specification and execution plan

> key: `plan` · gate: `approval` · next: `blocked`
> Gate: stop until the user approves the execution plan; `start` refuses an unapproved task.

Rewrite the raw requirement into a Markdown specification (Objective, Context, Requirements, Acceptance Criteria, Constraints, Out of Scope).

Write the execution plan as top-level Markdown checklist items (`- [ ]` at column 0); indented items are supporting detail and are not tracked. Group the plan by the child projects that actually exist inside the implementation scope. Name what changes, why, the files or modules, the order, dependencies, tests to add or change, and the real risks. `approve` refuses a plan with no top-level checklist item.

For a `group`, `feature`, or source-ticket request, create or upsert the smallest independently reviewable `task` tickets by matching existing child titles or source identifiers, each with `--kind` and `--parent-id`. For a free-form task with no parent, propose the detected kind and suggested parent in one confirmation and create a top-level task only after the user accepts.

New or changed plans stay `open` and unapproved. Stop and hand the tickets back for review.

## Blocked on a decision only a human can make?

> key: `blocked` · type: `branch`
> - **Yes: intent, scope, UX, data contract, integration, or risk is unresolved** → `clarify`
> - **No** → `branch`

Decide with the stop list at the top of this workflow. A local, reversible engineering choice that does not change product behavior is not a blocker: record it as an assumption in the specification and continue.

## Blocking questions

> key: `clarify` · gate: `ask_user` · next: `plan`
> Gate: stop and ask the user before continuing past this stage.

Run the `clarification` workflow (`pnpm -s vk workflow clarification`) with this ticket id and the situation. It reasons out the options, classifies each question by audience, records them so the ticket moves to `hold`, asks the developer before sending anything to a human channel, and stores the answers back on the ticket.

Do not code while such a question is open. When the answers arrive, update the specification or plan; a changed plan invalidates approval, so it returns to `plan` for review.

## Create the working branch

> key: `branch` · gate: `none` · next: `implement`

Stop here unless `get <id> --json` shows `user_reviewed = true` with a non-empty execution plan. A `group`, `feature`, or source-ticket request stops at `plan` instead: hand the generated tasks back and wait.

Follow [git-workflow.md](../skills/task-implementer/references/git-workflow.md) for naming and Git safety. Inspect the worktree, then branch from the base branch:

```bash
git status --short --branch
git fetch
git checkout <base-branch>
git pull --ff-only
git rev-parse HEAD
git checkout -b <prefix>/vk-<task-ticket-id>-<short-title>
```

Take the prefix from the task `kind` (`feature -> feat/`, `bugfix -> fix/`, `refactor -> refactor/`, `chore -> chore/`, `docs -> docs/`, `test -> test/`); set the kind first when it is missing. With a source ticket, use `<prefix>/<source-ticket-id>-vk-<task-ticket-id>-<short-title>`. If the base branch is missing or wrong for this repository, stop and ask.

Record the trace:

```bash
pnpm -s vk update <task-ticket-id> --branch "<branch>" --base-commit <base-head> --quiet
pnpm -s vk progress-log <task-ticket-id> --step "Checkout branch" --description "Created implementation branch" --percent 5 --quiet
```

## Implement the approved plan

> key: `implement` · gate: `none` · next: `verify`

Confirm the approved plan still names only scopes inside the implementation scope, and re-check those scopes with CodeGraph. If exploration proves the plan is materially wrong, update the plan through Vibe Kanban, which invalidates approval, and go back to `plan`.

For UI work, read the nearest `DESIGN.md` first; if the project has none and the change needs one, the `design-extraction` workflow produces it. Then read [react-ui-implementation.md](../skills/task-implementer/references/react-ui-implementation.md), and [react-reusable-components.md](../skills/task-implementer/references/react-reusable-components.md) when the task creates, extracts, or materially refactors reusable components.

Move the ticket and implement only the approved plan:

```bash
pnpm -s vk start <task-ticket-id> --description "Approved task implementation started" --quiet
```

Treat every top-level checklist item as a monitorable step. Set it `in_progress` before executing it and `completed` after verifying it:

```bash
pnpm -s vk progress-log <task-ticket-id> --step <number> --step-status in_progress --description "<what is starting>" --quiet
pnpm -s vk progress-log <task-ticket-id> --step <number> --step-status completed --description "<what was completed and verified>" --quiet
```

Omit `--percent` on step updates; the tool derives progress from completed steps. Update promptly rather than batching, so the board and the floating monitor stay truthful. If blocked, `hold` the ticket with the reason.

## Focused verification

> key: `verify` · gate: `none` · next: `local_review`

Run the project's checks for the changed scope: type check, lint, focused tests, and a build when the change can break one. Record the exact commands and their results on the verification step.

## Local user review

> key: `local_review` · gate: `local_review` · next: `reviewed`
> Gate: request the local review and stop until the user confirms; `add-commit` and `pr` refuse the task otherwise.

Review the diff yourself first, or with a review plugin the project prefers; [git-workflow.md](../skills/task-implementer/references/git-workflow.md) holds the review stance and what this gate means. Then request the review and stop:

```bash
pnpm -s vk local-review <task-ticket-id> --status requested --description @review.md --quiet
```

The description lists the changed files, the verification commands and results, and the local URL or command the user can use to try the change. Do not run `git commit`, `git push`, or `gh pr create` until `local_review` is `confirmed`.

## What did the local review say?

> key: `reviewed` · type: `branch`
> - **Confirmed** → `commit`
> - **Changes requested** → `implement`

## Commit

> key: `commit` · gate: `none` · next: `pr`

Stage only the files that belong to this task; keep unrelated user changes intact. Follow [git-workflow.md](../skills/task-implementer/references/git-workflow.md) for the message and commit contents, then record every commit:

```bash
pnpm -s vk add-commit <task-ticket-id> --commit-hash <hash> --url <commit-url> --branch <branch> --message "<message>" --quiet
```

## Pull request

> key: `pr` · gate: `none` · next: `close`

Push the branch and open the PR with GitHub CLI, or the delivery plugin the project prefers; [git-workflow.md](../skills/task-implementer/references/git-workflow.md) lists what the PR body must contain. Record the delivery trace and move the task to review:

```bash
pnpm -s vk pr <task-ticket-id> --pr-url <url> --pr-status open --description "PR created" --quiet
pnpm -s vk pipeline <task-ticket-id> --pipeline-status pending --pipeline-url <url> --description "Pipeline started" --quiet
pnpm -s vk review <task-ticket-id> --description "Implementation complete and PR is ready for review" --quiet
```

Offer to announce the PR through a notification plugin when the project has one, and record what ran with `action-log --action-type plugin:<name>`.

## Close

> key: `close` · gate: `none` · next: `end`

Close the task only when the PR is merged or the user explicitly accepts the implementation:

```bash
pnpm -s vk close <task-ticket-id> --description "Merged or accepted by user" --quiet
```
