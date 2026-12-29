---
name: task-implementation
description: "Execute an approved SDD Space task: branch, implement the plan, verify, run the agent review and fix loop, pass local user review, commit, and open the pull request."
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
- Before editing on start or resume, and after checkout changes, run the [planning revision comparison](../skills/task-implement/references/git-workflow.md#planning-revision) in each implementation worktree. Record the diff assessment. If the approach no longer fits, pause affected steps and propose a plan revision for approval.
- Keep unrelated user changes intact and commit only the files that belong to this task.
- Record progress against the plan's checklist steps as you go, so the board and the floating monitor stay truthful.

Stop and ask the user when the approved plan and the current code conflict in a way that changes product behavior or migration risk, when the base branch is unavailable or wrong for this repository, or when the selected delivery capability cannot authenticate or reach the target repository once a PR is requested.

## Create the working branch

> key: `checkout` · gate: `none` · next: `test_baseline` · skills: `extract-project-characteristics`

Before preparing the checkout, resolve each affected original source repository in `.agents/project-rules/README.md` and read its required `structure.md` and `conventions.md`. If missing, use [Extract Project Characteristics](../skills/extract-project-characteristics/SKILL.md) to create them. Cite the applicable rules when recording checkout and setup decisions.

Use [prepare-git-worktrees](../skills/prepare-git-worktrees/SKILL.md) for isolation. Use the workspace's ticket worktree helper where available. Verify the checkout, approved base and [branch naming](../skills/task-implement/references/git-workflow.md) before setup or edits.

Take the prefix from the task `kind` (`feature -> feat/`, `bugfix -> fix/`, `refactor -> refactor/`, `chore -> chore/`, `docs -> docs/`, `test -> test/`); set the kind first when it is missing. With a source ticket, use `<prefix>/<source-ticket-id>-sdd-<task-ticket-id>-<short-title>`.

Record the trace with `ticket_update` (`id`, `branch`, `base_commit`) and `ticket_progress_log` (`id`, `step: <approved step number>`, `step_status: "in_progress"`, `description`).

## Establish the test baseline

> key: `test_baseline` · gate: `none` · next: `implement`

Record the base commit, project-owned native runner, exact commands and selected regression results. Establish a passing characterization baseline for behavior-preserving refactors. Record known failures separately and resolve setup problems before treating a test result as Red.

## Implement the approved plan

> key: `implement` · gate: `none` · next: `blocked` · skills: `task-understanding, extract-project-characteristics, parallel-execution` · capabilities: `code-exploration`

Follow [conflict checks](../skills/use-sdd-space/references/knowledge-and-workflow.md#conflict-checks) on a blocked checkpoint or before changing a managed proposal.

In work mode start the approved child task by ID. Hooks resolve its checkout and assignment. On a continuation request, explain the scope and ask once. Retry the identical operation after explicit consent. Keep local-only work out of verification and publication records.

For [managed work](../skills/use-sdd-space/references/tickets.md#managed-planning-and-execution) reuse the current hook checkpoint. Call `ticket_assignment_context` when missing or stale. Refresh after each step or stage change. Inspect feedback and drift. Request only missing scope, source or knowledge. Preserve provenance for durable findings.

On start or resume check both required project rule documents against the actual checkout. Resolve worktrees to the original project. Verify the plan's entry points, wiring, consumers and native tests. Use the configured [exploration capability](../skills/use-sdd-space/references/context-capabilities.md). For discrepancies use [Task Understanding](../skills/task-understanding/SKILL.md). Route open decisions to `blocked` before affected edits. For material plan changes return to planning with `revision_reason` and obtain fresh approval.

Start approved work via `ticket_move` with `id`, `status: "in_progress"`, `workflow: "task-implementation"` and `description` when the current action permits. For [authorized parallel work](../skills/parallel-execution/SKILL.md), assign independent steps with scoped rules, acceptance IDs, contracts, exclusive paths, checkout and evidence requirements. Resolve shared interfaces first. The coordinator owns integration, progress and gates.

Follow [native TDD](../skills/task-implement/references/test-driven-implementation.md) for each behavior.

1. Write one native case and run it before production changes. Preserve a clean test-only Red checkpoint, stable case and assertion IDs, inputs, command and actual failure. Skips, timeouts, setup failures and empty selections are inconclusive.
2. Make the smallest passing change. Run the same case and regressions. Preserve the Green checkpoint and output. Re-establish Red if inputs change.
3. Refactor only on green, rerun focused tests after each change and preserve passing characterization baselines. Execute planned manual or specialized checks where applicable.

Treat every top-level checklist item as a monitorable step. The coordinating agent calls `ticket_progress_log` with `id`, `step`, `description`, and `step_status: "in_progress"` before executing or dispatching it and `step_status: "completed"` after verifying it. Omit `percent` on step updates; the tool derives it. If blocked on something the code cannot answer, use `ticket_move` with `status: "hold"` and the reason.

## Blocked on a decision only a human can make?

> key: `blocked` · type: `branch`
>
> - **Yes: the answer changes behavior, data, UX, or risk** → `clarify`
> - **No** → `verify`

## Blocking questions

> key: `clarify` · type: `workflow` · workflow: `clarification` · next: `implement`
> Read `clarification` with `workspace_workflow_get`, run it with this ticket, then continue at `implement`.

Hand over this ticket id and the situation, and stop coding until it is answered. If the answer changes the execution plan, update it (which links the answered question as the reason for the new version; include `revision_reason` if needed): that invalidates approval, and the task belongs back in `task-planning` before coding continues.

## Focused verification

> key: `verify` · gate: `none` · next: `agent_review` · skills: `parallel-execution`

Check the integrated candidate against both project rule files by ID. Record deviations. Use authorized independent checks where useful. Run all acceptance and regression suites, type checks, lint and build. Name every failure, including known failures. Match behavior to Red and Green evidence or a passing characterization baseline.

For [runtime TDD](../skills/task-implement/references/test-driven-implementation.md#runtime-work-tickets) run `sdd tdd-check --ticket <id> --input <snapshots.json>` on the clean review assignment. Standalone `--root` replay cannot unlock this gate. Record commands, results and snapshot. Missing or failed checks hold verification.

## Agent worktree review

> key: `agent_review` · gate: `none` · next: `agent_review_result` · skills: `review-worktree, parallel-execution`

Run [Review Worktree](../skills/review-worktree/SKILL.md) on the verified, integrated candidate. Review each affected repository's task diff and end-to-end flows using the approved specification, acceptance IDs, project rule files and verification evidence. Record the candidate, findings and proposed dispositions with `ticket_comment`. Use the verification checklist step for progress and the comment for findings and evidence. When the candidate changes, refresh verification before recording the review result.

## Agent review outcome

> key: `agent_review_result` · type: `branch`
>
> - **Confirmed blocking findings can be corrected within the approved scope** → `agent_fix`
> - **A blocking finding needs a material decision or changed scope** → `clarify`
> - **The verified candidate has no unresolved blocking findings** → `local_review`

Hold in review with the reason if required coverage or evidence is unavailable, or the fix loop cannot make progress. Record non-blocking follow-ups for the user handoff. A material plan change returns to planning and approval with `revision_reason` explaining why the new version is needed.

## Fix agent review findings

> key: `agent_fix` · gate: `none` · next: `verify` · skills: `review-worktree, parallel-execution`

Fix the confirmed in-scope findings in the assigned worktrees. Use the same Red–Green–Refactor and checkpoint requirements as `implement`. The coordinator updates the findings and evidence, then sends the integrated candidate through verification and agent review again.

## Local user review

> key: `local_review` · gate: `local_review` · next: `reviewed`
> Gate: request the local review and stop until the user confirms; `ticket_add_commit` and `ticket_pr` refuse the task otherwise.

Confirm the latest candidate has completed `verify` and `agent_review`, including when resuming from a ticket that points to the local user gate. If evidence is missing or stale, resume verification and agent review first. Then call `ticket_request_review` with `id` and `description` and stop.

The description lists the changed files, agent-review findings and dispositions, verification commands and results, remaining limitations, and the local URL or command the user can use to try the change. Wait for `local_review` to be `confirmed` before committing, pushing, or creating the PR.

## What did the local review say?

> key: `reviewed` · type: `branch`
>
> - **Confirmed** → `commit`
> - **Changes requested** → `implement`

When changes are requested, read `pending_feedback` and `plan_history` from `ticket_get`. If rework changes the specification or execution plan, update it via `ticket_update` so the local-review feedback is linked to the new version (adding `revision_reason` when needed).

## Commit

> key: `commit` · gate: `none` · next: `pr`

Verify the task diff and reviewed candidate still match the user-confirmed snapshot. Changes to the candidate go through verification, agent review and a fresh local user review before Git delivery. Stage only the files that belong to this task. Follow [git-workflow.md](../skills/task-implement/references/git-workflow.md) for the message and commit contents, then record every commit with `ticket_add_commit` (`id`, `commit_hash`, `url`, `branch`, `message`).

## Pull request

> key: `pr` · gate: `none` · next: `close` · capabilities: `delivery`

Resolve the project's `delivery` capability, check readiness, and use the authorized provider to push the branch and open the PR. [git-workflow.md](../skills/task-implement/references/git-workflow.md) lists what the PR body must contain. Record the delivery trace and move the task to review:

- `ticket_pr` with `id`, `pr_url`, `pr_status: "open"`, and `description`.
- `ticket_pipeline` with `id`, `pipeline_status: "pending"`, `pipeline_url`, and `description`.
- `ticket_move` with `id`, `status: "in_review"`, and `description`.

Offer to announce the PR through a notification plugin when the project has one, and record what ran with `ticket_action_log` and `action_type: "plugin:<name>"`.

## Close

> key: `close` · gate: `none` · next: `end`

After merge or explicit user acceptance, call `ticket_move` with `status: "closed"` and a description. A direct request to close or move a ticket counts as acceptance for that status change. Act without asking again, even after a revision change. Keep verification, local review and Git delivery evidence unchanged.
