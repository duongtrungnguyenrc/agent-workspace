---
name: task-implementation
description: "Implement and verify an SDD Space task, review the candidate and deliver under the applicable gates."
default: false
base_branch: develop
implementation_scope: source/**
start: checkout
---

# Task implementation

> Resume the current checkpoint. Start at `checkout` for a fresh implementation. Follow each stage’s `next` and the applicable branch.

For a bound run use [TDD and Deliver](../skills/use-sdd-space/references/tickets.md#tdd). Follow the current checkpoint and configured gates. The checkout, manual start and delivery commands below apply to ticket-only work.

Holds for every stage:

- Keep code changes inside this workflow's implementation scope. Go outside it only when the approved task explicitly requires a workspace-level supporting change.
- Implement the approved plan and nothing else. Work that grows beyond it goes back to `task-planning` as a new or revised task.
- Before editing on start or resume, and after checkout changes, run the [planning revision comparison](../skills/task-execution/references/git-workflow.md#planning-revision) in each implementation worktree. Record the diff assessment. If the approach no longer fits, pause affected steps and propose a plan revision for approval.
- Keep unrelated user changes intact and commit only the files that belong to this task.
- Record progress against the plan's checklist steps as you go, so the board and the floating monitor stay truthful.

Stop and ask the user when the approved plan and the current code conflict in a way that changes product behavior or migration risk, when the base branch is unavailable or wrong for this repository, or when the selected delivery capability cannot authenticate or reach the target repository once a PR is requested.

## Create the working branch

> key: `checkout` · gate: `none` · next: `test_baseline` · skills: `extract-project-characteristics`

Before preparing the checkout, resolve each affected original source repository in `.agents/project-rules/README.md` and read its required `structure.md` and `conventions.md`. If missing, use [Extract Project Characteristics](../skills/extract-project-characteristics/SKILL.md) to create them. Cite the applicable rules when recording checkout and setup decisions.

For a run, verify the engine-provisioned worktree and continue at the baseline. For ticket-only work use [prepare-git-worktrees](../skills/prepare-git-worktrees/SKILL.md) for isolation. Use the workspace's ticket worktree helper where available. Verify the checkout, approved base and [branch naming](../skills/task-execution/references/git-workflow.md) before setup or edits.

For ticket-only work take the prefix from the task `kind` (`feature -> feat/`, `bugfix -> fix/`, `refactor -> refactor/`, `chore -> chore/`, `docs -> docs/`, `test -> test/`); set the kind first when it is missing. With a source ticket, use `<prefix>/<source-ticket-id>-sdd-<task-ticket-id>-<short-title>`.

For ticket-only work record the trace with `ticket_update` (`id`, `branch`, `base_commit`) and `ticket_progress_log` (`id`, `step: <approved step number>`, `step_status: "in_progress"`, `description`).

## Establish the test baseline

> key: `test_baseline` · gate: `none` · next: `implement`

Record the base commit, project-owned native runner, exact commands and selected regression results. Establish a passing characterization baseline for behavior-preserving refactors. Record known failures separately and resolve setup problems before treating a test result as Red.

## Implement the approved plan

> key: `implement` · gate: `none` · next: `blocked` · skills: `task-understanding, extract-project-characteristics, task-execution, test-driven-development` · capabilities: `code-exploration`

Follow [conflict checks](../skills/use-sdd-space/references/knowledge-and-workflow.md#conflict-checks) on a blocked checkpoint or before changing a managed proposal.

For ticket-only work start the approved child task by ID. Hooks resolve its checkout and assignment. On a continuation request, explain the scope and ask once. Retry the identical operation after explicit consent. Do not ask again for edits within the active assignment; apply the normal review and publication gates independently.

For [managed work](../skills/use-sdd-space/references/tickets.md#managed-planning-and-execution) reuse the current hook checkpoint. Call `ticket_assignment_context` when missing or stale. Refresh after each step or stage change. Inspect feedback and drift. Request only missing scope, source or knowledge. Preserve provenance for durable findings.

On start or resume check both required project rule documents against the actual checkout. Resolve worktrees to the original project. Verify the plan's entry points, wiring, consumers and native tests. Use the configured [exploration capability](../skills/use-sdd-space/references/context-capabilities.md). For discrepancies use [Task Understanding](../skills/task-understanding/SKILL.md). Route open decisions to `blocked` before affected edits. For material plan changes return to planning with `revision_reason` and recheck the applicable approval gate.

For ticket-only work start via `ticket_move` with `id`, `status: "in_progress"`, `workflow: "task-implementation"` and `description` when the current action permits. For [authorized parallel work](../skills/task-execution/references/parallel-execution.md), assign independent steps with scoped rules, acceptance IDs, contracts, exclusive paths, checkout and evidence requirements. Resolve shared interfaces first. The coordinator owns integration, progress and gates.

For a bound plan with subproject assignments, start a separate TDD implementer for each ready task in its prepared worktree, including a single ready task. Give it the approved task and scoped inputs. If worker dispatch is unavailable, execute one prepared assignment at a time in its checkout. Submit Red and Green commits with the child candidate. Runtime verification and integration complete the step and unblock its dependents.

Follow the [TDD execution skill](../skills/test-driven-development/SKILL.md#execute-the-approved-cycle) for each behavior. Run any approved manual or specialized checks as applicable.

Treat every top-level checklist item as a monitorable step. For a bound run check observed step status before logging. The coordinator uses `ticket_progress_log` with `id`, `step`, `description`, and `step_status: "in_progress"` before execution if still pending, and `step_status: "completed"` after verifying it. Omit `percent` on step updates; the tool derives it. Record blockers with `step_status: "blocked"` and route unresolved decisions to clarification.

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

> key: `verify` · gate: `none` · next: `agent_review` · skills: `task-execution, test-driven-development`

Check the integrated candidate against both project rule files by ID. Record deviations. Use authorized independent checks where useful. Run all acceptance and regression suites, type checks, lint and build. Name every failure, including known failures. Match behavior to Red and Green evidence or a passing characterization baseline.

For [runtime TDD](../skills/test-driven-development/references/native-verification.md#runtime-work-tickets) run `sdd tdd-check --ticket <id> --input <snapshots.json>` on the clean review assignment. For a managed subproject plan pass a JSON file containing `{}` to replay all verified child snapshots and run the approved integration checks. Standalone `--root` replay cannot unlock this gate. Record commands, results and snapshot. Missing or failed checks hold verification.

## Agent worktree review

> key: `agent_review` · gate: `none` · next: `agent_review_result` · skills: `review-worktree, task-execution`

Run [Review Worktree](../skills/review-worktree/SKILL.md) on the verified, integrated candidate. Review each affected repository's task diff and end-to-end flows using the approved specification, acceptance IDs, project rule files and verification evidence. Record the candidate, findings and proposed dispositions with `ticket_comment`. Use the verification checklist step for progress and the comment for findings and evidence. When the candidate changes, refresh verification before recording the review result.

## Agent review outcome

> key: `agent_review_result` · type: `branch`
>
> - **Confirmed blocking findings can be corrected within the approved scope** → `agent_fix`
> - **A blocking finding needs a material decision or changed scope** → `clarify`
> - **The verified candidate has no unresolved blocking findings** → `local_review`

Hold in review with the reason if required coverage or evidence is unavailable, or the fix loop cannot make progress. Record non-blocking follow-ups for the user handoff. A material plan change returns to planning and approval with `revision_reason` explaining why the new version is needed.

## Fix agent review findings

> key: `agent_fix` · gate: `none` · next: `verify` · skills: `review-worktree, task-execution`

Fix the confirmed in-scope findings in the assigned worktrees. Use the same Red–Green–Refactor and checkpoint requirements as `implement`. The coordinator updates the findings and evidence, then sends the integrated candidate through verification and agent review again.

## Local user review

> key: `local_review` · gate: `local_review` · next: `reviewed`
> Gate: for a run, transition to Deliver after agent review, then call the transition for Deliver. Follow the returned gate. For ticket-only work request local review and wait for confirmation.

For a run, present the verified checkout, commit, changes, test results and inspection command when local review is enabled. For a waiting PR gate present the PR and head. Resume through [Deliver](../skills/use-sdd-space/references/tickets.md#deliver) after a decision. A rejected candidate returns to TDD.

For ticket-only work follow the manual procedure below.

Confirm the latest candidate has completed `verify` and `agent_review`, including when resuming from a ticket that points to the local user gate. If evidence is missing or stale, resume verification and agent review first. Then call `ticket_request_review` with `id` and `description` and stop.

The description lists the changed files, agent-review findings and dispositions, verification commands and results, remaining limitations, and the local URL or command the user can use to try the change. Wait for `local_review` to be `confirmed` before committing, pushing, or creating the PR.

## What did the local review say?

> key: `reviewed` · type: `branch`
>
> - **Gate passed or skipped by configuration** → `commit`
> - **Changes requested** → `implement`

When changes are requested, read `pending_feedback` and `plan_history` from `ticket_get`. If rework changes the specification or execution plan, update it via `ticket_update` so the local-review feedback is linked to the new version (adding `revision_reason` when needed).

## Commit

> key: `commit` · gate: `none` · next: `pr`

For a run, use the verified TDD commit from the report and continue from the engine checkpoint. For ticket-only work verify the task diff and reviewed candidate still match the user-confirmed snapshot. Changes to the candidate go through verification, agent review and a fresh local user review before Git delivery. Stage only the files that belong to this task. Follow [git-workflow.md](../skills/task-execution/references/git-workflow.md) for the message and commit contents, then record every commit with `ticket_add_commit` (`id`, `commit_hash`, `url`, `branch`, `message`).

## Pull request

> key: `pr` · gate: `none` · next: `close` · capabilities: `delivery`

For a run, use the engine’s PR receipt and wait on any configured PR gate. For ticket-only work resolve the project's `delivery` capability, check readiness, and use the authorized provider to push the branch and open the PR. [git-workflow.md](../skills/task-execution/references/git-workflow.md) lists what the PR body must contain. Record the delivery trace and move the task to review:

- `ticket_pr` with `id`, `pr_url`, `pr_status: "open"`, and `description`.
- `ticket_pipeline` with `id`, `pipeline_status: "pending"`, `pipeline_url`, and `description`.
- `ticket_move` with `id`, `status: "in_review"`, and `description`.

Offer to announce the PR through a notification plugin when the project has one, and record what ran with `ticket_action_log` and `action_type: "plugin:<name>"`.

## Close

> key: `close` · gate: `none` · next: `end`

For a run, verify the completed checkpoint and report the confirmed merge, ticket closure and cleanup. For ticket-only work, after merge or explicit user acceptance, call `ticket_move` with `status: "closed"` and a description. A direct request to close or move a ticket counts as acceptance for that status change. Act without asking again, even after a revision change. Keep verification, local review and Git delivery evidence unchanged.
