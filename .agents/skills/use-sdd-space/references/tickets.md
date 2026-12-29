# Ticket and workspace workflow operations

Use the local workspace MCP connection (`sdd-mcp --workspace`) for agent ticket operations. Use the tool schemas from `tools/list`; the examples below show tool names and arguments, not shell commands. The existing CLI remains available to developers and existing integrations.

## Ticket model

- A `group` describes a user story or capability. Its `feature` children describe individual use cases. Both use `specification` for product documentation.
- A `task` is an implementation unit under a group or feature, or a standalone ticket when the workflow permits. Its `specification` captures implementation context; its `execution_plan` must be reviewed before implementation.
- `id` and `parent_id` are positive integers (use `42` for `SDD-42`). `source_*` identifies an external requirement, not a parent ticket.
- When intake leaves the parent unresolved, call `ticket_search` with `query` and `parent_for: "task"`. Review `kind_detection` and up to three `parent_suggestion` candidates. Confirm the kind and suggested parent for free-form task intake; omit `parent_id` only after the user accepts a standalone task.
- Use `ticket_create` for a ticket and `ticket_update` for changes. Follow the [ticket and plan templates](../../write-product-specs/references/ticket-templates.md) for scenario, contract, acceptance and verification coverage. Write the specification before the execution plan. Pass Markdown as literal text, never as `@file` syntax. See the [worked order submission plan](../../write-product-specs/references/order-submission-plan.md) for concrete inputs, outcomes and verification.

## Managed planning and execution

For runtime work sessions, use the following sequence in addition to the ticket model above.

1. Resolve scope. A single valid task ID leads to planning. For a group or feature select a child task. Ask for scope on an unknown ID or no match. For multiple IDs or inferred matches, present the returned candidates. On `scope-pending` with listed candidates, a human in a separate local terminal chooses a listed ID with `sdd agent-intake confirm <intake_id> <numeric-id>`. Resume with `sdd agent-intake resume <intake_id>`. This selects scope only.
2. Reuse the task or create a confirmed draft with `type: "task"` and no specification or plan. Update its parent separately. Check source requirements, project rules, implementation and native tests. Fetch a brief only for missing context.
3. Call `ticket_planning_context` with e.g. `{"id":42,"query":"inventory limit","path":"src/inventory.ts","checkout":"source/backend"}`. Omit `checkout` at the workspace Git root. Use a tracked source or test file. While `planning_evidence.complete` is false, repeat those inputs with `after_event_id` set to the last `event_id`. Join `documents[].text` by `revision_id` in contiguous UTF-16 offset order, then parse the redacted JSON. Restart without a cursor on stale context. Resolve contradictions before continuing.
4. Before each specification or plan write, [assess the exact proposal](knowledge-and-workflow.md#conflict-checks) against all active constraints. Write the specification via `ticket_update`. Repeat step 3 before writing the plan and after the plan edit before human approval. Missing pages, changed graph references, a changed HEAD or changes anywhere in the referenced file can block the operation. Highlight the **inspected branch and full commit SHA for each repository**. Follow [planning revision checks](../../task-implement/references/git-workflow.md#planning-revision) before implementation and on resume. Evaluate committed, staged, unstaged and untracked changes. If they invalidate the approach, propose a revised plan and wait for approval.
5. After approval in work mode call `ticket_move` to `in_progress` with the task ID. Hooks issue and refresh scoped assignments automatically. Respect explicit bindings. From workspace root the runtime prefers the task worktree, then the nearest ancestor for the approved project. Starting from an ancestor worktree is also valid. If the hook requests continuation, explain the specific risk, ask once and retry the same action only after a direct affirmative reply in this session. Local-only consent cannot approve a plan, resolve conflicts or authorize delivery. Reuse a fresh hook checkpoint. If missing, call `ticket_assignment_context` or resume via `ticket_agent_hook` with `step-resume`. On step changes inspect `active_step`. If instructions are truncated, retrieve the missing details from the approved plan. A stale native session needs a fresh prompt or restart. For auditing inspect `ticket_agent_evidence` for recorded checkpoints. Keep tokens in the agent environment.
6. For runtime TDD use the review assignment on the clean candidate. Run `sdd tdd-check --ticket 42 --input /absolute/path/to/snapshots.json` with the actual task ID and absolute `red` and `green` checkout paths in the JSON. A standalone check cannot unlock managed verification. Request review of the verified candidate and wait for human confirmation before delivery.

## Lifecycle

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
