# Ticket and workspace workflow operations

Use the local workspace MCP connection (`sdd-mcp --workspace`) for agent ticket operations. Use the tool schemas from `tools/list`; the examples below show tool names and arguments, not shell commands. The existing CLI remains available to developers and existing integrations.

## Ticket model

- Decide each record's purpose, explicit type and valid parent before creating it. Use [Choose the ticket type](../../spec-driven-development/references/ticket-templates.md#choose-the-ticket-type) for the full hierarchy. A `group` describes a capability; its `feature` children describe use cases. Use requirement, decision and evidence records for traceable obligations, settled choices and artifacts.
- A `task` is the smallest implementation or executable verification unit under a group or feature, or a standalone ticket when the workflow permits. Only a task owns an `execution_plan`. Group and feature specifications hold scope, acceptance and verification expectations. Feature tasks reference the feature specification revision and their plan must pass the applicable SDD gate.
- `id` and `parent_id` are positive integers (use `42` for `SDD-42`). `source_*` identifies an external requirement, not a parent ticket.
- When intake leaves the parent unresolved, call `ticket_search` with `query` and `parent_for: "task"`. Review `kind_detection` and up to three `parent_suggestion` candidates. Assess the suggested parent and confirm the scope choice before creation.
- Use `ticket_create` for a ticket and `ticket_update` for changes. Follow the [ticket and plan templates](../../spec-driven-development/references/ticket-templates.md) for scenario, contract, acceptance and verification coverage. Write the specification before the execution plan. Pass Markdown as literal text, never as `@file` syntax. See the [worked order submission plan](../../spec-driven-development/references/order-submission-plan.md) for concrete inputs, outcomes and verification.

## Managed planning and execution

Use the injected checkpoint. With a **run_id** for a fresh intake or bound task, follow the [workflow run](#workflow-run) below. For a ticket without a run, use [ticket-only execution](#ticket-only-execution). A ticket ID alone does not identify a workflow run.

## Workflow run

Read only the current phase. Use `workflow_run_get` with `{"run_id":"<uuid>"}` on resume, after a decision or when the checkpoint is stale. Read `phase`, `revision`, `artifact.payload`, `ticket_id` and `gate`. Use `workspace_config_get` for sources and approval settings. Treat `allowed_tools` as action names and use MCP `tools/list` for actual schemas.

At each phase boundary call `workflow_run_transition` with `{"run_id":"<uuid>","expected_revision":1,"command_id":"<unique-operation-id>"}` using the current revision. Reuse the same arguments after a lost response. Read the checkpoint before retrying an error. Use a fresh command ID for a different transition. A waiting gate suspends the operation. Resume after the decision using the live revision. On configuration drift stop and reconcile the scope with the workspace owner.

### Intake

Use the original prompt and current checkpoint. Follow-ups reuse the active session run. Use an explicit run ID or active SDD ticket ID to resume elsewhere. Start a separate request with `New request:` or `Yêu cầu mới:`. For a fresh intake:

1. Call `query_engine_state` with `run_id`, then `query_knowledge_graph` with `run_id`, `query` and `view: "current"`. For a ticket search retain `id` and continue with the returned `cursor` until exhausted.
2. Read relevant tracked files with `read_code_mcp` using `run_id` and a workspace-relative `path` under a configured source. Keep this phase read-only.
3. Compare candidate tasks and groups against the request. Ask whether to resume similar work. When a group fits, explain the match and ask whether to link it or create a separate group. Otherwise propose group creation or standalone scope. The local user records the choice with `sdd agent-intake confirm <intake_id> <listed-numeric-id|create-group|standalone>`. Read the result with `sdd agent-intake resume <intake_id>`. Resume an existing active task by its run ID.
4. Transition to SDD after lookup, graph and code evidence and any required clarification. Check the saved `intake_summary`. For an explicit ticket without an intake handle, check for a bound run. If none exists, use the ticket-only path for that existing ticket.

### SDD

Compare the prompt, current knowledge, cited revisions and live code. Resolve disagreements through [conflict checks](knowledge-and-workflow.md#conflict-checks) and user Q&A. Confirm scope before creating a task. For `create-group`, call `workflow_group_create` with `run_id` and `title` and reuse the returned ID. For a fresh task call `ticket_create` with `run_id`, `type: "task"`, `title` and the selected `parent_id` unless standalone. Use one task and one configured Git root per run. Reuse the bound ticket on retry.

For a feature that spans subprojects, bind the run to an integration task under the feature. `read_code_mcp` returns the Git root and tracked project boundary evidence for a file in `sources`. Create or reuse an implementation task for each scope using `ticket_create` with the same run and feature IDs and a stable `task_key`. Save each task's own plan and link its feature revision. The integration task references the implementation task IDs and stores the integrated verification checks. Follow the [task plan schema](../../spec-driven-development/references/ticket-templates.md#subproject-task-plans).

Complete [planning pages](#planning-pages) before each write. Save the specification first, then the plan with scope, acceptance IDs, test inputs and dependencies. Refresh after the plan and after feedback. Call `workflow_plan_validate` and fix every reported issue. Transition with the current revision. With `approvals.sdd_review` enabled, present the current spec and plan for approval in the UI or local CLI. On rejection read `pending_feedback` and `plan_history`, revise with `revision_reason` and refresh evidence. With review disabled the runtime records its own authorization. Confirm the `spec_artifact` and provisioned checkout on entry to TDD.

### TDD

Use `artifact.payload.worktree` and the current assignment. The transition starts the ticket and provisions the checkout. Compare the planned base and current diff. Follow [native TDD](../../test-driven-development/references/native-verification.md#runtime-work-tickets) and [parallel execution](../../task-execution/references/parallel-execution.md) when applicable. Use `ticket_progress_log` with `id`, `step` (position or exact title), `description` and `step_status` to record blockers and verified completion of each active step. Hooks record observed edits and can start the step. Refresh the assignment after each step.

If the approved scope or native TDD inputs need revision, call `workflow_run_reopen_sdd` with `run_id`, `expected_revision`, a unique `command_id` and a concrete `reason`. The local CLI is `sdd workflow-reopen-sdd --run-id <uuid> --expected-revision <n> --command-id <id> --reason '<reason>'`. Retry with identical arguments after a lost response. Read the SDD checkpoint, refresh planning context, repair the existing ticket and apply the configured SDD gate. The runtime keeps the Git worktree and opens affected checklist steps again. Refresh the assignment after re-entering TDD.

If the existing parent still fits, reuse it. To change it, ask the user to decide and have them record the choice with `sdd workflow-scope-confirm --run-id <uuid> --expected-revision <n> --scope <SDD-id|create-group|standalone>`. For `create-group`, call `workflow_group_create` and then update the task link. Keep work in the bound Git root and use a linked task for another repository.

On the integrated candidate, run the managed three-snapshot replay and `sdd ticket verify <id>` with the pinned review assignment. Run agent review, fix findings and repeat affected checks. Transition only with all steps complete and the verified worktree clean. Check the `tdd_report` commit.

For a plan with subproject assignments, use native Red and Green snapshots in each child worktree. After every child is verified and integrated, pass a JSON file containing `{}` as the input to `sdd tdd-check --ticket <id> --input <file>`. The runtime replays the stored snapshots and runs the plan's contract, project regression and feature checks on the integrated candidate. If review rejects the candidate, reopen SDD to scope the delta. An unchanged task with unchanged prerequisite evidence can carry into the approved plan and still requires replay on the next candidate.

### Deliver

Call the transition for Deliver with the current revision. The provider configured in `delivery.command` publishes the verified commit. If missing, report the configuration blocker and retain the checkpoint. With `approvals.local_review: true` the engine waits before publication. With `approvals.pr_review: true` it waits after PR creation and before merge. A disabled gate is recorded as skipped by configuration. Present the exact checkout and commit or PR and head for review. The user decides in the Plan tab or with `sdd workflow-gate --run-id <run_id> --gate-id <gate.id> --target-ref '<gate.target_ref>' --decision approve` or `reject`.

On delivery rejection reload the TDD checkpoint and verify a revised candidate. On provider or cleanup failure resume the same run and retry the transition. Let the engine record publication, `in_review`, confirmed merge, cleanup and closure. Report the final `delivery_report` with the ticket, commit, PR, merge and cleanup result.

### Planning pages

1. Call `ticket_planning_context` with e.g. `{"id":42,"query":"inventory limit","path":"src/inventory.ts","checkout":"source/backend"}`. Omit `checkout` at the workspace Git root. Use a tracked source or test file. While `planning_evidence.complete` is false, repeat those inputs with `after_event_id` set to the last `event_id`. Join `documents[].text` by `revision_id` in contiguous UTF-16 offset order, then parse the redacted JSON. Restart without a cursor on stale context. Resolve contradictions before continuing.
2. Before each specification or plan write, [assess the exact proposal](knowledge-and-workflow.md#conflict-checks) against all active constraints. Write the specification via `ticket_update`. Repeat step 1 before writing the plan and after the plan edit before the SDD gate. Missing pages, changed graph references, a changed HEAD or changes anywhere in the referenced file can block the operation. Highlight the **inspected branch and full commit SHA for each repository**. Follow [planning revision checks](../../task-execution/references/git-workflow.md#planning-revision) before implementation and on resume. Evaluate committed, staged, unstaged and untracked changes. If they invalidate the approach, propose a revised plan and recheck the applicable gate.

## Ticket-only execution

For tickets without a bound run:

1. Resolve scope. A single valid task ID leads to planning. For a group or feature select a child task. Ask for scope on an unknown ID or no match. For multiple IDs or inferred matches, present the returned candidates. On `scope-pending` with listed candidates, a human in a separate local terminal chooses a listed ID with `sdd agent-intake confirm <intake_id> <numeric-id>`. Resume with `sdd agent-intake resume <intake_id>`. This selects scope only.
2. Reuse the task or create a confirmed draft with `type: "task"` and no specification or plan. Update its parent separately. Check source requirements, project rules, implementation and native tests. Fetch a brief only for missing context.
3. Complete [planning pages](#planning-pages) before each write and refresh before approval.
4. Save the specification and then the execution plan using separate `ticket_update` calls.
5. After approval in work mode call `ticket_move` to `in_progress` with the task ID. If a start or edit is blocked only by missing plan approval, present the current plan and ask the user whether to approve that revision. For other continuation prompts, explain the specific risk. Interpret the next user reply in context; never require specific words or a ticket ID. Use the decision command injected by the native hook only after an explicit decision. Decline for refusal or a different request; ask for clarification if uncertain. After reporting consent, retry the identical action. The hook records plan approval on retry when that was the question; do not invoke approval as an agent tool. Local-only consent cannot approve a plan, resolve conflicts or authorize delivery. Hooks issue and refresh scoped assignments automatically. Respect explicit bindings. From workspace root the runtime prefers the task worktree, then the nearest ancestor for the approved project. Starting from an ancestor worktree is also valid. Reuse a fresh hook checkpoint. If missing, call `ticket_assignment_context` or resume via `ticket_agent_hook` with `step-resume`. On step changes inspect `active_step`. If instructions are truncated, retrieve the missing details from the approved plan. A stale native session needs a fresh prompt or restart. For auditing inspect `ticket_agent_evidence` for recorded checkpoints. Keep tokens in the agent environment.
6. For runtime TDD use the review assignment on the clean candidate. Run `sdd tdd-check --ticket 42 --red /absolute/path/to/red --green /absolute/path/to/green` with the actual task ID and checkout paths. A standalone check cannot unlock managed verification. Request review of the verified candidate and wait for human confirmation before delivery.

## Lifecycle

For a bound run use [workflow run](#workflow-run) for transitions. Manual status and review operations apply to tickets without a run. Both paths use the same ticket reads and progress tools.

- A human can move an approved task to `in_progress` from the board or local CLI without an assignment. This changes ticket status only. The agent still starts the task through the managed hook, even if the ticket already shows `in_progress`.
- `ticket_request_review` moves the verified task to `in_review`. Human confirmation of that candidate sets `ready_to_deliver`; requested changes return it to `in_progress`. Never use `ticket_move` to grant delivery. Recheck the candidate before delivery; a new verification invalidates the prior review.

- When the user asks to close or move a ticket to `in_review`, call `ticket_move` directly. For example, use `{"id":42,"status":"closed","description":"User requested closure"}`. No repeat review or verification is needed for the status change. Respect conflict checks and record only actual evidence. Git delivery still requires its own review.

- Use `ticket_brief` for missing scope, gates or feedback on a known ticket. Check `manifest.omitted` and follow relevant `next_calls`. Reserve full history and graph traversal for specific gaps.
- **`ticket_branch_history`** returns chronological lifetime history across a ticket's ancestor/descendant branch (filterable by `all | decisions | versions | feedback | delivery`).
- Use `ticket_link_revision` to connect exact revisions. Check the endpoints with `ticket_graph`. See [knowledge and workflow tools](knowledge-and-workflow.md).
- `ticket_get` returns related tickets, history, `plan_history` (numbered versions with linked feedback and rationale), `pending_feedback` (unaddressed user comments, plan-change requests, answered questions, and local-review feedback), plan steps, current workflow guidance and `workspace_drift`. It defaults to compact revisions (`include_full_revisions: false`) and the last `events_limit: 30` events. `ticket_list` returns slim summary rows without raw spec/plan blobs. Fetch `workspace_workflow_get` only when required stage guidance is missing or stale. `workspace_workflow_list` lists choices; `ticket_reload` acknowledges user-made UI changes after the agent re-reads them. Git and editor changes do not require reload.
- Plans use top-level Markdown checklist items (`- [ ]` at column 0). Indented items are supporting notes. Every specification or execution-plan edit creates a new numbered version (`v1`, `v2`, ...) inside the same ticket, auto-links pending feedback as decision reasons, and can invalidate approval and local review. From `v2` onward, `ticket_update` requires either pending feedback (or `reason_event_ids`) or a written `revision_reason`. Wait for the human to approve the current plan before `ticket_move` to `in_progress`. Humans can reject an approved or draft plan via **Request plan changes** (UI / HTTP `POST /api/tickets/:id/plan-changes` / CLI `request-changes`), which is not exposed as an agent MCP tool.
- Call `ticket_progress_log` with `id`, `step` (number or exact label), `step_status` (`pending`, `in_progress`, `completed`, or `blocked`), and `description`. Omit `percent` on step updates; the service derives it. Use `percent` only for milestones before the checklist starts.
- `ticket_questions` takes `id`, `category`, `questions`, and an optional `description`. A write replaces that category, leaves others intact, and moves the ticket to `hold`. Use `dry_run: true` to validate. Requirement and design questions cannot include code evidence; secrets are rejected. Technical questions should cite evidence. `ticket_answer_question` records an actual supplied answer inline with its `respondent`, using a question number or exact text.
- `ticket_request_review` requests local human review. Wait for confirmation in the UI before recording commits or PRs. Approval, review confirmation, and deletion are not agent tools. Closing after acceptance is not a substitute for review.
- Use `description` on moves, progress, PRs, pipeline updates, and actions. Shared ticket events keep the board updated. Use `ticket_activity` with `limit` and `before` to browse recent events.

## Source tickets

An external source ticket is the human-managed requirement. Resolve it through the project's [requirement-source capability](context-capabilities.md); use the configured provider or authorized supplied material. Ask for missing material if neither is available.

Send `source_type`, `source_id`, `source_url`, `source_snapshot`, and `source_evidence` to `ticket_create` or `ticket_update`. Preserve the stable external ID across refreshes. The snapshot includes relevant labels, state, body and comments. Evidence is an array of `{ "type": "image" | "link", "url": "https://...", "label": "...", "description": "..." }`. Capture significant diagrams, screenshots, attachments, logs, and references with provenance. Fetch them when authorized; never invent inaccessible evidence or store credentials or private attachment tokens.

## Common calls

| Tool                     | Example arguments                                                                                                             |
| ------------------------ | ----------------------------------------------------------------------------------------------------------------------------- |
| `ticket_brief`           | `{ "id": 42, "max_bytes": 4096 }`                                                                                            |
| `ticket_branch_history`  | `{ "id": 42, "filter": "decisions", "limit": 20 }`                                                                            |
| `ticket_link_revision`   | `{ "id": 42, "from_revision_id": 105, "to_revision_id": 87, "link_type": "implements" }`                                        |
| `ticket_get`             | `{ "id": 42 }`                                                                                                                |
| `workspace_workflow_get` | `{ "name": "task-planning" }`                                                                                                 |
| `ticket_search`          | `{ "query": "notification preferences", "parent_for": "task" }`                                                               |
| `ticket_move`            | `{ "id": 42, "status": "hold", "description": "Waiting for a decision" }`                                                     |
| `ticket_progress_log`    | `{ "id": 42, "step": 1, "step_status": "in_progress", "description": "Started the first step" }`                              |
| `ticket_questions`       | `{ "id": 42, "category": "requirement", "questions": "- Which policy applies?" }`                                             |
| `ticket_answer_question` | `{ "id": 42, "category": "requirement", "question": 1, "answer": "Use the existing policy.", "respondent": "Product Owner" }` |
| `ticket_request_review`  | `{ "id": 42, "description": "Changed files, test results and local verification instructions" }`                              |
| `ticket_add_commit`      | `{ "id": 42, "commit_hash": "abc123", "branch": "feat/sdd-42-preferences" }`                                                  |
| `ticket_pr`              | `{ "id": 42, "pr_url": "https://example.com/pull/42", "pr_status": "open", "description": "PR opened" }`                      |
