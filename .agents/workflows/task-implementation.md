---
name: task-implementation
description: "Execute an approved SDD Space task: branch, implement the plan, verify, pass the local review, commit, and open the pull request."
default: false
base_branch: develop
implementation_scope: source/**
start: checkout
---

# Task implementation

> Start at `checkout` and follow each stage's `next`. A branch chooses the next stage from its conditions; `end` finishes the task.

Run this workflow on a task that `task-planning` has already taken through approval. It writes the code, so it is the half with the local review gate.

Holds for every stage:

- Keep code changes inside this workflow's implementation scope. Go outside it only when the approved task explicitly requires a workspace-level supporting change.
- Implement the approved plan and nothing else. Work that grows beyond it goes back to `task-planning` as a new or revised task.
- Keep unrelated user changes intact and commit only the files that belong to this task.
- Record progress against the plan's checklist steps as you go, so the board and the floating monitor stay truthful.

Stop and ask the user when the approved plan and the current code conflict in a way that changes product behavior or migration risk, when the base branch is unavailable or wrong for this repository, or when the selected delivery capability cannot authenticate or reach the target repository once a PR is requested.

## Create the working branch

> key: `checkout` · gate: `none` · next: `test_baseline`

Follow [git-workflow.md](../skills/implement-tickets/references/git-workflow.md) for naming and Git safety. Use [prepare-git-worktrees](../skills/prepare-git-worktrees/SKILL.md) to inspect or create the isolated workspace before editing. For a source project, use `pnpm sdd:worktree --ticket SDD-<id> --branch <branch> --source-branch <base> <source/project>`. Inspect the resulting worktree and base before implementation. For the workspace repository, follow the general worktree procedure. Use the approved workflow base and perform setup and baseline verification from the resulting worktree.

Take the prefix from the task `kind` (`feature -> feat/`, `bugfix -> fix/`, `refactor -> refactor/`, `chore -> chore/`, `docs -> docs/`, `test -> test/`); set the kind first when it is missing. With a source ticket, use `<prefix>/<source-ticket-id>-sdd-<task-ticket-id>-<short-title>`.

Record the trace:

```bash
pnpm sdd ticket update <task-ticket-id> --branch "<branch>" --base-commit <base-head> --quiet
pnpm sdd ticket progress-log <task-ticket-id> --step "Checkout branch" --description "Created implementation branch" --percent 5 --quiet
```

## Establish the test baseline

> key: `test_baseline` · gate: `none` · next: `implement`

Record the base commit, project-owned native runner, exact commands and selected regression results. Establish a passing characterization baseline for behavior-preserving refactors. Record known failures separately and resolve setup problems before treating a test result as Red.

## Implement the approved plan

> key: `implement` · gate: `none` · next: `blocked` · skills: `analyze-evidence` · capabilities: `code-exploration`

Re-check the scopes named in the plan with the project's `code-exploration` provider. Follow [Context capabilities](../skills/use-sdd-space/references/context-capabilities.md) for selection and fallback. If exploration proves the plan is materially wrong, update it through SDD Space, which invalidates approval, and let the task go back to `task-planning`.

When the approved plan and current code appear inconsistent, use [Analyze Evidence](../skills/analyze-evidence/SKILL.md) to compare the relevant inputs and identify whether the difference is the intended change or a decision requiring clarification. Carry unresolved decisions to `blocked` before editing affected code.

For UI work, read the nearest `DESIGN.md` first; if the project has none and the change needs one, the `design-extraction` workflow produces it. Then read [react-ui-implementation.md](../skills/implement-tickets/references/react-ui-implementation.md), and [react-reusable-components.md](../skills/implement-tickets/references/react-reusable-components.md) when the task creates, extracts, or materially refactors reusable components.

Move the ticket and implement only the approved plan:

```bash
pnpm sdd ticket start <task-ticket-id> --workflow task-implementation --description "Approved task implementation started" --quiet
```

Before writing or changing tests, read [test-driven implementation](../skills/implement-tickets/references/test-driven-implementation.md). For each small behavior change, repeat Red–Green–Refactor:

1. Red: select an acceptance criterion or invariant, write a native test for one observable behavior, then run it before changing the corresponding production behavior. Preserve a clean test-only Git checkpoint and record its stable test identity, test inputs, exact command and expected assertion failure. An empty selection, skip, timeout or setup error is inconclusive.
2. Green: make the smallest production change that satisfies the test. Run the same test and relevant regression tests. Preserve a clean Green checkpoint and record the runner output. When the test inputs change, establish a fresh Red on the pre-implementation behavior.
3. Refactor: improve structure with the tests green, running the relevant tests after each refactoring change. For behavior-preserving work, maintain the passing characterization baseline.

Repeat until the approved acceptance criteria are covered. Use the project's native test framework and runner; for outcomes that require manual or specialized verification, document the applicable observable check and evidence in the approved plan. Use the existing verification executor's per-test command report when configured. See [test-driven implementation](../skills/implement-tickets/references/test-driven-implementation.md) for the adapter contract.

Treat every top-level checklist item as a monitorable step. Set it `in_progress` before executing it and `completed` after verifying it:

```bash
pnpm sdd ticket progress-log <task-ticket-id> --step <number> --step-status in_progress --description "<what is starting>" --quiet
pnpm sdd ticket progress-log <task-ticket-id> --step <number> --step-status completed --description "<what was completed and verified>" --quiet
```

Omit `--percent` on step updates; the tool derives progress from completed steps. If blocked on something the code cannot answer, `hold` the ticket with the reason.

## Blocked on a decision only a human can make?

> key: `blocked` · type: `branch`
>
> - **Yes: the answer changes behavior, data, UX, or risk** → `clarify`
> - **No** → `verify`

## Blocking questions

> key: `clarify` · type: `workflow` · workflow: `clarification` · next: `implement`
> Run the `clarification` workflow (`pnpm sdd workflow clarification`) with this ticket, then come back and continue at `implement`.

Hand over this ticket id and the situation, and stop coding until it is answered. If the answer changes the execution plan, update it: that invalidates approval, and the task belongs back in `task-planning` before coding continues.

## Focused verification

> key: `verify` · gate: `none` · next: `local_review`

Run the project's documented regression suites on the final candidate and record failing tests by name, including known failures. Run applicable type checks, lint and build. Re-run the acceptance tests and check that each approved behavior has corresponding Red and Green evidence, or a passing characterization baseline for refactoring. Run `pnpm sdd tdd-check --root <final-checkout> --input <execution.json>` with the planned Red assertion ID for every behavioral TDD cycle, or use the equivalent configured blocking managed verification check. Test code, executed results and a zero exit status are required before local review. A missing or failed check holds the ticket in verification. Record the exact commands, results and candidate snapshot on the verification step.

## Local user review

> key: `local_review` · gate: `local_review` · next: `reviewed`
> Gate: request the local review and stop until the user confirms; `add-commit` and `pr` refuse the task otherwise.

Review the diff yourself first, or with a review plugin the project prefers; [git-workflow.md](../skills/implement-tickets/references/git-workflow.md) holds the review stance and what this gate means. Then request the review and stop:

```bash
pnpm sdd ticket local-review <task-ticket-id> --status requested --description @review.md --quiet
```

The description lists the changed files, the verification commands and results, and the local URL or command the user can use to try the change. Wait for `local_review` to be `confirmed` before committing, pushing, or creating the PR.

## What did the local review say?

> key: `reviewed` · type: `branch`
>
> - **Confirmed** → `commit`
> - **Changes requested** → `implement`

## Commit

> key: `commit` · gate: `none` · next: `pr`

Stage only the files that belong to this task. Follow [git-workflow.md](../skills/implement-tickets/references/git-workflow.md) for the message and commit contents, then record every commit:

```bash
pnpm sdd ticket add-commit <task-ticket-id> --commit-hash <hash> --url <commit-url> --branch <branch> --message "<message>" --quiet
```

## Pull request

> key: `pr` · gate: `none` · next: `close` · capabilities: `delivery`

Resolve the project's `delivery` capability, check readiness, and use the authorized provider to push the branch and open the PR. [git-workflow.md](../skills/implement-tickets/references/git-workflow.md) lists what the PR body must contain. Record the delivery trace and move the task to review:

```bash
pnpm sdd ticket pr <task-ticket-id> --pr-url <url> --pr-status open --description "PR created" --quiet
pnpm sdd ticket pipeline <task-ticket-id> --pipeline-status pending --pipeline-url <url> --description "Pipeline started" --quiet
pnpm sdd ticket review <task-ticket-id> --description "Implementation complete and PR is ready for review" --quiet
```

Offer to announce the PR through a notification plugin when the project has one, and record what ran with `action-log --action-type plugin:<name>`.

## Close

> key: `close` · gate: `none` · next: `end`

Close the task only when the PR is merged or the user explicitly accepts the implementation:

```bash
pnpm sdd ticket close <task-ticket-id> --description "Merged or accepted by user" --quiet
```
