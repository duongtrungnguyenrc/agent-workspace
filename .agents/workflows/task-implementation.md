---
name: task-implementation
description: "Execute an approved SDD Space task: branch, implement the plan, verify, run the agent review and fix loop, pass local user review, commit, and open the pull request."
default: false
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

> key: `checkout` · gate: `none` · next: `test_baseline` · skills: `extract-project-characteristics`

Before preparing the checkout, resolve each affected original source repository in `.agents/project-rules/README.md` and read its required `structure.md` and `conventions.md`. If missing, use [Extract Project Characteristics](../skills/extract-project-characteristics/SKILL.md) to create them. Cite the applicable rules when recording checkout and setup decisions.

Follow [git-workflow.md](../skills/implement-tickets/references/git-workflow.md) for naming and Git safety. Use [prepare-git-worktrees](../skills/prepare-git-worktrees/SKILL.md) to inspect or create the isolated workspace before editing. For a source project, use `pnpm sdd:worktree --ticket SDD-<id> --branch <branch> --source-branch <base> <source/project>`. Inspect the resulting worktree and base before implementation. For the workspace repository, follow the general worktree procedure. Use the configured base branch and perform setup and baseline verification from the resulting worktree.

Call `workspace_config_get({})` before creating the branch. Use `config.baseBranch` as the source branch and `config.sources` to determine the configured source paths; do not assume a fixed branch or source directory.

Take the prefix from the task `kind` (`feature -> feat/`, `bugfix -> fix/`, `refactor -> refactor/`, `chore -> chore/`, `docs -> docs/`, `test -> test/`); set the kind first when it is missing. With a source ticket, use `<prefix>/<source-ticket-id>-sdd-<task-ticket-id>-<short-title>`.

Record the trace with `ticket_update` (`id`, `branch`, `base_commit`) and `ticket_progress_log` (`id`, `step: "Checkout branch"`, `description`, `percent: 5`).

## Establish the test baseline

> key: `test_baseline` · gate: `none` · next: `implement`

Record the base commit, project-owned native runner, exact commands and selected regression results. Establish a passing characterization baseline for behavior-preserving refactors. Record known failures separately and resolve setup problems before treating a test result as Red.

## Implement the approved plan

> key: `implement` · gate: `none` · next: `blocked` · skills: `analyze-evidence, extract-project-characteristics, delegate-parallel-tasks` · capabilities: `code-exploration`

Re-check the scopes named in the plan with the project's `code-exploration` provider. Follow [Context capabilities](../skills/use-sdd-space/references/context-capabilities.md) for selection and fallback. Read `ticket_brief` before executing so `gates.pending_feedback`, `plan_history_deltas`, sibling context, and linked confirmed Engine KG decisions/invariants are understood in one call (use `ticket_branch_history` for deeper rework analysis and `ticket_get` when full raw revisions are needed). If exploration reveals a durable invariant, decision, or constraint, propose it back to the Engine KG as `inferred` via `space_propose_claim` or `space_propose_link` with verified provenance. If exploration proves the plan is materially wrong, update it through SDD Space with `revision_reason` (which creates a new version and invalidates approval), and let the task go back to `task-planning`.

Read both registered rule files for every affected source project before editing, including when resuming directly at this stage. Resolve ticket worktrees to their original project key. Create missing rule files with the extraction skill before editing. Verify the applicable structure and conventions against the actual checkout and use their rule IDs in implementation decisions. Use the approved plan's feature implementation or maintenance entry point. Open its concrete precedent, registration and native tests. For features, follow the documented component and wiring sequence; for maintenance, trace the changed behavior and preserve applicable invariants and consumer contracts. Refresh incomplete guidance during planning when needed. Route material conflicts through planning or clarification before editing affected code.

When the approved plan and current code appear inconsistent, use [Analyze Evidence](../skills/analyze-evidence/SKILL.md) to compare the relevant inputs and identify whether the difference is the intended change or a decision requiring clarification. Carry unresolved decisions to `blocked` before editing affected code.

For UI work, read the nearest `DESIGN.md` first; if the project has none and the change needs one, the `design-extraction` workflow produces it. Then read [react-ui-implementation.md](../skills/implement-tickets/references/react-ui-implementation.md), and [react-reusable-components.md](../skills/implement-tickets/references/react-reusable-components.md) when the task creates, extracts, or materially refactors reusable components.

Call `ticket_move` with `id`, `status: "in_progress"`, `workflow: "task-implementation"`, and `description`. Implement only the approved plan. When authorized parallel agents are available, use [Delegate Parallel Tasks](../skills/delegate-parallel-tasks/SKILL.md) for independent ready checklist items. Give each agent its scoped project rules, approved contracts and acceptance IDs, actual checkout, exclusive write ownership, native tests and checkpoint evidence requirements. Resolve shared interfaces before dependent work, and schedule shared registration according to its actual prerequisites, with its own TDD evidence when behavior changes. The coordinating agent manages worktree setup, progress records, integration and gates. If packages are dependent, schedule them after their prerequisites.

Before writing or changing tests, read [test-driven implementation](../skills/implement-tickets/references/test-driven-implementation.md). For each small behavior change, repeat Red–Green–Refactor:

1. Red: select an acceptance criterion or invariant and write a native test for one observable behavior in the target project's native test source set for the affected module. Run it before changing the corresponding production behavior. Preserve a clean test-only Git checkpoint and record its stable test identity, test inputs, exact command and expected assertion failure. An empty selection, skip, timeout or setup error is inconclusive.
2. Green: make the smallest production change that satisfies the test. Run the same test and relevant regression tests. Preserve a clean Green checkpoint and record the runner output. When the test inputs change, establish a fresh Red on the pre-implementation behavior.
3. Refactor: improve structure with the tests green, running the relevant tests after each refactoring change. For behavior-preserving work, maintain the passing characterization baseline.

Repeat until the approved acceptance criteria are covered. Use the project's native test framework and runner; for outcomes that require manual or specialized verification, document the applicable observable check and evidence in the approved plan. Use the existing verification executor's per-test command report when configured. See [test-driven implementation](../skills/implement-tickets/references/test-driven-implementation.md) for the adapter contract.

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

> key: `verify` · gate: `none` · next: `agent_review` · skills: `delegate-parallel-tasks`

Read both registered project rule files and compare the final diff with their mandatory rules, including component ownership, interfaces, naming, file placement and native tests. Record evidence and any approved deviations by rule ID in verification.

Use independent agent checks or failure investigation where resources and dependencies allow. Integrate all accepted packages and verify their combined behavior on the final candidate before local review.

Run the project's documented regression suites on the final candidate and record failing tests by name, including known failures. Run applicable type checks, lint and build. Re-run the acceptance tests and check that each approved behavior has corresponding Red and Green evidence, or a passing characterization baseline for refactoring. Run `pnpm sdd tdd-check --root <final-checkout> --input <execution.json>` with the planned Red assertion ID for every behavioral TDD cycle, or use the equivalent configured blocking managed verification check. Test code, executed results and a zero exit status are required before local review. A missing or failed check holds the ticket in verification. Record the exact commands, results and candidate snapshot on the verification step.

## Agent worktree review

> key: `agent_review` · gate: `none` · next: `agent_review_result` · skills: `review-worktree, delegate-parallel-tasks`

Run [Review Worktree](../skills/review-worktree/SKILL.md) on the verified, integrated candidate. Review each affected repository's task diff and end-to-end flows using the approved specification, acceptance IDs, project rule files and verification evidence. Record the candidate, findings and proposed dispositions with `ticket_comment`. Use the verification checklist step for progress and the comment for findings and evidence. When the candidate changes, refresh verification before recording the review result.

## Agent review outcome

> key: `agent_review_result` · type: `branch`
>
> - **Confirmed blocking findings can be corrected within the approved scope** → `agent_fix`
> - **A blocking finding needs a material decision or changed scope** → `clarify`
> - **The verified candidate has no unresolved blocking findings** → `local_review`

Hold in review with the reason if required coverage or evidence is unavailable, or the fix loop cannot make progress. Record non-blocking follow-ups for the user handoff. A material plan change returns to planning and approval with `revision_reason` explaining why the new version is needed.

## Fix agent review findings

> key: `agent_fix` · gate: `none` · next: `verify` · skills: `review-worktree, delegate-parallel-tasks`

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

Verify the task diff and reviewed candidate still match the user-confirmed snapshot. Changes to the candidate go through verification, agent review and a fresh local user review before Git delivery. Stage only the files that belong to this task. Follow [git-workflow.md](../skills/implement-tickets/references/git-workflow.md) for the message and commit contents, then record every commit with `ticket_add_commit` (`id`, `commit_hash`, `url`, `branch`, `message`).

## Pull request

> key: `pr` · gate: `none` · next: `close` · capabilities: `delivery`

Resolve the project's `delivery` capability, check readiness, and use the authorized provider to push the branch and open the PR. [git-workflow.md](../skills/implement-tickets/references/git-workflow.md) lists what the PR body must contain. Record the delivery trace and move the task to review:

- `ticket_pr` with `id`, `pr_url`, `pr_status: "open"`, and `description`.
- `ticket_pipeline` with `id`, `pipeline_status: "pending"`, `pipeline_url`, and `description`.
- `ticket_move` with `id`, `status: "in_review"`, and `description`.

Offer to announce the PR through a notification plugin when the project has one, and record what ran with `ticket_action_log` and `action_type: "plugin:<name>"`.

## Close

> key: `close` · gate: `none` · next: `end`

Call `ticket_move` with `status: "closed"` and a description only when the PR is merged or the user explicitly accepts the implementation.
