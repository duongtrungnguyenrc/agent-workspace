# Ticket and workspace workflow operations

Use the local workspace MCP connection (`sdd-mcp --workspace`) for agent ticket operations. Use the tool schemas from `tools/list`; the examples below show tool names and arguments, not shell commands. The existing CLI remains available to developers and existing integrations.

## Ticket model

- A `group` describes a user story or capability. Its `feature` children describe individual use cases. Both use `specification` for product documentation.
- A `task` is an implementation unit under a group or feature, or a standalone ticket when the workflow permits. Its `specification` captures implementation context; its `execution_plan` must be reviewed before implementation.
- `id` and `parent_id` are positive integers (use `42` for `SDD-42`). `source_*` identifies an external requirement, not a parent ticket.
- Call `ticket_search` with `query` and `parent_for: "task"` before asking for a ticket ID or parent. Review `kind_detection` and up to three `parent_suggestion` candidates. Confirm the kind and suggested parent for free-form task intake; omit `parent_id` only after the user accepts a standalone task.
- Use `ticket_create` for a ticket and `ticket_update` for changes. Follow the [ticket and plan templates](../../write-product-specs/references/ticket-templates.md) for scenario, contract, acceptance and verification coverage. Write the specification before the execution plan. Pass Markdown as literal text, never as `@file` syntax. See the [worked order submission plan](../../write-product-specs/references/order-submission-plan.md) for concrete inputs, outcomes and verification.

## Lifecycle

- **`ticket_brief`** is the primary single-call entry point before planning or executing a task. It returns a UTF-8 budgeted 5-layer payload: `gates` (workflow stage/reason, `pending_feedback`, unanswered questions, drift), `current_task` (active spec/plan, steps, `plan_history_deltas` with line diffs & decision reasons), `branch_context` (ancestors, children, siblings with Q&A/commits), `knowledge` (linked confirmed Engine KG decisions/invariants, `stale_warnings`, `inferred`, and unconfirmed `candidate_links`), and `manifest` (omitted items + `next_calls`).
- **`ticket_branch_history`** returns chronological lifetime history across a ticket's ancestor/descendant branch (filterable by `all | decisions | versions | feedback | delivery`).
- **`ticket_link_knowledge` / `ticket_unlink_knowledge`** explicitly link or unlink a workspace ticket and Engine Knowledge Graph entities (`work_item`, `constrained_by`, `implements`, `relates_to`). Automatic keyword matches remain `candidate_links` until explicitly linked.
- `ticket_get` returns related tickets, history, `plan_history` (numbered versions with linked feedback and rationale), `pending_feedback` (unaddressed user comments, plan-change requests, answered questions, and local-review feedback), plan steps, current workflow guidance and `workspace_drift`. It defaults to compact revisions (`include_full_revisions: false`) and the last `events_limit: 30` events. `ticket_list` returns slim summary rows without raw spec/plan blobs. Call `workspace_workflow_get` with the named workflow and read its current stage. `workspace_workflow_list` lists choices; `ticket_reload` acknowledges user-made UI changes after the agent re-reads them. Git and editor changes do not require reload.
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
| `ticket_brief`           | `{ "id": 42, "max_bytes": 24576 }`                                                                                            |
| `ticket_branch_history`  | `{ "id": 42, "filter": "decisions", "limit": 20 }`                                                                            |
| `ticket_link_knowledge`  | `{ "ticket_id": 42, "entity_id": "dec-1", "relation": "constrained_by" }`                                                     |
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
