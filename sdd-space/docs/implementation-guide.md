# SDD Space Implementation Guide

## Purpose

SDD Space is a local-first workspace for specification-driven development. Use it to capture requirements, approve a specification and execution plan, track implementation and review, and retain Git and verification evidence. The source workspace runs on Node.js 24 and the pnpm version pinned in the root manifest. [Setup and repository layout](../../README.md)

## Scope Boundaries

The application uses SQLite, Express, Socket.IO, React, Vite, TypeScript, and Tailwind CSS. The server binds to loopback by default. LAN mode requires explicit configuration and authentication. Connector credentials are encrypted in the workspace vault.

Agents use workspace MCP for ticket operations. [Native hooks](../cli/agent-native-hook.mjs) deliver context and preflight selected operations through the CLI. The [runtime](../sdd/runtime/agent-runtime.mjs) rechecks managed operations even if the host skips a hook. The ticket service reads and writes ticket revisions, evidence, graph links, verification records, and delivery history. The managed engine binds Git operations and verification evidence to approved revisions. The agent host owns model access and process, filesystem, and network isolation for actions outside those managed operations. Host containment needs separate verification for each deployed harness.

## Local application architecture

| Area                                                 | Responsibility                                                                                                                                                                                                  |
| ---------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [CLI](../cli/sdd.mjs)                                | Routes `pnpm sdd ticket` to workspace ticket commands and runs standalone and assignment-bound native TDD checks.                                                                                                                    |
| [Tickets](../tickets/application/ticket-service.mjs) | Shares ticket operations across MCP, CLI and HTTP. Ticket persistence lives under `tickets/persistence/`.                                                                                                   |
| [Workspace](../workspace/)                           | Resolves workspace paths, settings, skills, capabilities, and workflow documents.                                                                                                                               |
| [SDD engine](../sdd/)                                | Owns versioned contracts, workflow execution, knowledge, evidence, and managed Git operations.                                                                                                                  |
| [Server](../server/index.ts)                         | Composes the HTTP and Socket.IO runtime. [API](../server/api.ts) owns workspace routes, [HTTP](../server/http.ts) serves the SPA and handles errors, and [watchers](../server/watchers.ts) handle file changes. |
| [UI](../ui/src/)                                     | Provides Kanban, ticket detail, SDD review, and workspace editors.                                                                                                                                              |

The engine stores project-scoped entities, immutable revisions, claims, relationships, and evidence. Source imports retain provenance. Context discovery pins the applicable configuration, Work Item, source and rule revisions before proposal and approval. Knowledge retrieval and conflict feedback are advisory until an authorized actor confirms a decision.

Ticket approval identifies the approved knowledge revision. Verification and local review identify the candidate Git commit. Workflow documents guide the coding agent through ticket operations.

## Ticket Types

Every ticket has a `type`. Keep the type set small and useful for agent planning:

```text
group
feature
task
requirement
decision
evidence
```

`requirement`, `decision`, and `evidence` are versioned knowledge tickets linked to a feature or task. Evidence kinds are document, qa, review, and verification. Every ticket keeps immutable knowledge snapshots and exact revision links.

`group` is the user-story level: a coherent product capability, or a UAT/QC feedback or maintenance theme that needs related tasks. `feature` is one use case: scenario or workflow coverage under a group. `task` is for implementation or maintenance work. Databases created before this type set are migrated on open (`US -> group`, `use_case -> feature`, top-level feedback groups `-> group`, nested ones `-> feature`).

### Task Kind

Tickets also carry an optional `kind` that classifies the work intent, primarily for `task` tickets:

```text
feature
bugfix
refactor
chore
docs
test
```

`kind` maps one-to-one to the Git branch prefix (`feat/`, `fix/`, `refactor/`, `chore/`, `docs/`, `test/`) and is a board filter and grouping. When a task is created without an explicit kind, the CLI and API detect it from weighted keyword signals in the title (double weight), raw requirement, specification, and source snapshot, and store the result together with `kind_source` and `kind_confidence` in the `ticket.created` event payload. Keep the detection heuristic small and transparent; the agent confirms low-confidence results with the user rather than adding more machinery.

### Free-Form Task Intake

In work mode, a single explicit task ID selects planning context. A group or feature requires task selection. Resolve multiple IDs or inferred matches with the user. Ask for scope on missing or unknown references. A saved intake decision survives restart and grants no approval. See [managed planning and execution](../../.agents/skills/use-sdd-space/references/tickets.md#managed-planning-and-execution) for confirmation and resume commands.

A task requested without a ticket id or parent should be linked to the feature it belongs to. `smart-search --parent-for task` returns `kind_detection`, a `parent_suggestion` with `confidence` (`high`, `medium`, `low`) and up to three candidates, and ranked results. Ranking prefers `feature` parents for tasks, adds a bonus when every query token appears in the title, and halves cancelled tickets. The agent presents the proposed kind and parent to the user for confirmation before creating the task; a top-level task is created only after the user accepts it.

Use parent-child links for product-doc workflows:

```text
group ticket
  feature ticket[]
    task ticket[]  # created/upserted when implementation is requested
```

The `task` ticket is the approval and implementation unit. Approval, verification, local review, and delivery records reference the current ticket knowledge revision and candidate Git commit. A changed revision or commit re-arms the gate. Store the execution plan that needs user approval on the `task` ticket. Parent `group` and `feature` tickets provide product context and should link to their child tickets.

A `group` is a root and a `feature` belongs to a group. A `task` can stand alone or belong to a group or feature. A `requirement` belongs to a feature, a `decision` belongs to a feature or requirement, and `evidence` belongs to a feature, task, requirement, or decision. Record source material and feedback on the existing ticket unless it needs its own revision history or identity.

The feature is the anchor for enhancement context. Use `ticket_brief` or `pnpm sdd ticket brief <id> --json` to retrieve current knowledge and cited historical revisions, original source fields, revision links, and unresolved contradictions. Q&A and review feedback remain evidence. Check `branch_context.feature_knowledge.unresolved_contradiction_count` and the byte-budget manifest before drafting a specification. Retrieve full revision content via `ticket_get` with `include_full_revisions` or `ticket_branch_history` with `include_snapshots`.

Older workspace databases receive an initial snapshot for each existing ticket from its persisted content and timestamps. Earlier plan revisions retain their original history. The migration identifies the initial snapshot actor as `unknown` where the database provides no revision author.

Story-definition workflows should stop at `group -> feature[]`. Do not generate task tickets or execution plans while turning an idea, feature map, or product note into product documentation. Codebases drift quickly, so task tickets should be created or updated only when the user asks to implement a `group` or `feature`; at that time the agent must scan the current codebase and create the smallest reviewable tasks with fresh execution plans.

## Ticket Lifecycle

Supported statuses:

```text
open
ready_to_implement
in_progress
hold
cancelled
in_review
closed
```

Typical flow:

```text
open -> ready_to_implement -> in_progress -> in_review -> closed
```

Approving the plan of an open task moves it to Ready to implement. A plan revision or request for changes returns a queued task to Open for approval. A task on Hold stays on Hold when its plan is approved.

Treat that flow as a convention, not a hard transition graph. The CLI, API, and drag-and-drop UI may move a ticket between any supported statuses because activity history records the previous status, next status, actor, timestamp, and description. Keep validation limited to whether the target status is one of the supported values.

## Approval Gate

Use [task planning](../../.agents/workflows/task-planning.md) to read the source and parent context, inspect the current code and native tests, and write the specification before the execution plan. Resolve material product, design, data, and integration questions through the clarification workflow. Record approval for the current task plan before starting. Material plan changes require approval again.

[Task implementation](../../.agents/workflows/task-implementation.md) establishes the checkout and test baseline, records progress per plan step, verifies the candidate, and requests local review. Wait for confirmed local review before committing, pushing, or opening a pull request. Follow the current repository rules for worktree scope and delivery. [Contributor instructions](../../AGENTS.md)

For runtime-managed tasks, start with a draft. Read all pages of `ticket_planning_context` before writing the specification, before writing the plan and again before approval. While `planning_evidence.complete` is false, send the previous `event_id` as `after_event_id` with the same inputs. Join document fragments by revision in contiguous offset order and parse the JSON. Restart on a stale cursor. The persisted check covers exact graph references, HEAD and the whole referenced file, including bytes outside the excerpt. Resolve conflicts and update parents separately before reloading context.

After calling `ticket_request_review`, share its `review_path` on the workspace UI with the reviewer. If verification passed but review was not requested, the reviewer can select **Request local review** on the ticket. That action queues review for the verified candidate; it does not confirm it. The reviewer then selects **Confirm local review** after inspecting the candidate.

For manual verification of task candidates covered by the revision gate, run a native check on a clean Git checkout and request review of that exact commit. The check runs only from the local CLI and records its command, exit result, approval event, ticket revision, and Git commit. A failed or stale check blocks delivery, and the confirmation identifies the verification event shown on the review request. Existing tasks enter this gate when approved again.

```bash
pnpm sdd ticket verify <id> --command '["pnpm","test"]' --json
pnpm sdd ticket local-review <id> --status requested --description "Inspect the verified candidate"
pnpm sdd ticket local-review <id> --status confirmed --verification-event-id <event-id>
pnpm sdd ticket add-commit <id> --commit-hash <verified-commit>
```

Workspace entry points use ticket revisions, evidence tickets, worktrees, verification, local review, and delivery history. Fresh workspace databases initialize the ticket schema.

## Ticket Content

### Source Ticket

Store optional source context without trying to synchronize with external systems. Source tickets are human-managed requirements from Jira, another Kanban board, Linear, GitHub Issues, or similar systems. SDD Space tickets are agent work tickets.

```text
source_type
source_id
source_url
source_snapshot
source_evidence
user_comments
open_questions
```

`source_evidence` is a JSON array of small evidence records:

```json
[
  {
    "type": "image",
    "url": "https://source-system.example/attachment.png",
    "label": "Checkout error screenshot",
    "description": "Fetched from source ticket PROJ-123"
  }
]
```

Agents fetch source content through the relevant source-system tool and store relevant image or link evidence here. The detail UI previews images and keeps evidence URLs navigable.

When a user provides one or more source tickets, the agent should fetch/explore those source tickets with the relevant user-provided skill or tool, then create or update one or more SDD Space `task` work tickets. Do not create mirrored SDD Space tickets solely to represent external source tickets.

### Implementation Specification

Rewrite raw requirements into a clear Markdown specification. The usual shape is:

```md
# Objective

## Context

## Requirements

## Acceptance Criteria

## Constraints

## Out of Scope
```

Extend the sections when useful, but keep the format predictable.

### Execution Plan

Create the execution plan only after the user asks for implementation and after exploring the current source code. Use the project's available code-exploration capability to understand architecture, execution flow, dependencies, affected code, existing abstractions, side effects, test coverage, and realistic implementation scope.

Highlight the **inspected branch and full commit SHA** for each affected repository. At start and resume, [compare against the planning revision](../../.agents/skills/task-execution/references/git-workflow.md#planning-revision) including committed, staged, unstaged and untracked changes. Explain their effect on the proposed approach. If scope or contracts change, propose an updated plan and wait for approval.

Trace each success, alternative, boundary and exception scenario to a stable acceptance ID. Specify preconditions, inputs, observable results, error responses, state changes and prohibited side effects. Define affected API, event and storage contracts, compatibility and retry behavior. See the [worked order submission plan](../../.agents/skills/spec-driven-development/references/order-submission-plan.md) for duplicate requests and failure paths.

For managed work, indent the acceptance IDs, exceptions, contract references and expected proof directly under each step. The runtime reads until the next unindented line. It delivers up to 1,500 characters as `active_step.instructions`. If `instructions_truncated` is set, consult the approved revision before acting. A null step means the checklist is complete. Verification and review remain separate gates.

Use top-level Markdown checklist items (`- [ ]` at column 0) as ordered, monitorable steps; indented checklist items are supporting detail and are not tracked. The tool derives plan-step rows from those items, preserves status when an unchanged label remains after editing, and supports `pending`, `in_progress`, `completed`, and `blocked`. `approve` fails when a task plan has no top-level checklist item. The plan should reference the actual repository structure and explain:

- what needs to change
- why it needs to change
- relevant files or modules
- implementation order
- dependencies
- stable acceptance IDs, native test cases and fixtures, the expected Red assertion, and regression commands
- important risks or constraints

Group the execution plan by the child projects that actually exist inside the workflow's implementation scope, such as backend, frontend, mobile, or other project-specific areas. Do not invent groups that are not present in the repository.

## Git Trace

Keep enough Git information to understand what was implemented without replacing Git itself.

At minimum, store:

```text
branch
base_commit
head_commit
progress_percent
pr_url
pr_number
pr_status
pipeline_status
pipeline_url
action_items
```

Track associated commits with:

```text
commit_hash
parent_hash
branch
message
author
created_at
```

## Ticket Removal

Support explicit ticket deletion from the CLI (`delete <id> [--cascade]`), the API (`POST /api/tickets/:id/delete` with `{ cascade }` or `DELETE /api/tickets/:id?cascade=true`), and the ticket detail page behind a confirmation dialog.

- Refuse to delete a ticket that still has child tickets unless cascade is requested; cascade removes the whole subtree, children first.
- Before removing each ticket, record a `ticket.deleted` event whose payload snapshots `title`, `type`, `kind`, `status`, `parent_id`, `children_deleted`, and the optional description.
- Delete the ticket row plus its revisions and commits, but keep `ticket_events` rows so the activity log remains a complete audit trail. Activity queries left-join `tickets` and expose `ticket_exists`; deleted entries fall back to the snapshot values for title, type, kind, and status.

## Runtime logs

The lazy `/runtime` view displays completed managed hook callbacks and workspace MCP ticket calls. In a work session, trigger a prompt or a managed preflight. A preflight can be allowed or denied. A conflict can return a blocked decision while still delivering recovery context. Use the ticket verification and review evidence for durable workflow decisions. Logging is best effort and runs outside business transactions. Errors that occur before dispatch and rejected MCP schemas may never reach a handler.

```mermaid
flowchart LR
  H[Native hook dispatch] --> L[Record normalized metadata]
  M[MCP ticket handler] --> L
  L --> D[(SQLite last 10000)]
  D --> P[Check latest ID every 500 ms with subscribers]
  P --> S[Authenticated socket notification]
  S --> A[Protected incremental GET]
  D --> A
  A --> V[Newest 2000 with virtual scrolling]
```

`GET /api/runtime/logs?after=123` returns `{events,truncated}` ordered by descending ID. The cursor is exclusive. A stale cursor yields the newest bounded window and a truncation flag. The socket transports a high-water ID. The view subscribes with `runtime:watch`, fetches again on reconnect and releases its listener on pause or unmount. Each draw uses 48 px rows and five additional rows on each side. Filters apply to the buffered window. Event times use UTC at rest and local clock time in the list. Measured duration covers the handler, excluding transport, external model time and browser rendering.

## Activity History

Record lightweight events for important ticket actions. Useful event types include:

```text
ticket.created
ticket.deleted
ticket.updated
ticket.spec_updated
ticket.plan_created
ticket.plan_updated
ticket.approval_invalidated
ticket.approved
ticket.implementation_started
ticket.progress_updated
ticket.progress_logged
ticket.status_changed
ticket.commit_added
ticket.pr_updated
ticket.pipeline_updated
ticket.action_logged
ticket.user_commented
ticket.questions_opened
ticket.question_answered
ticket.review_requested
ticket.workspace_reloaded
ticket.closed
```

Each event should contain:

```text
ticket_id
type
actor
payload
created_at
```

The global activity endpoint is cursor-paginated by event id: `GET /api/activity?limit=<1-200>&before=<event-id>` returns `{ events, has_more, next_cursor }` newest first, and the CLI mirrors it with `activity --limit <n> --before <event-id>`. Each activity row joins the current ticket title, type, kind, and status and includes `ticket_exists`.

## Persistence

Use SQLite as the only datastore. Keep the schema small and inspectable.

Core workspace ticket tables:

```text
tickets
ticket_revisions
ticket_commits
ticket_events
ticket_plan_steps
```

Store `parent_id` on `tickets` to link `group -> feature[] -> task[]` when that hierarchy exists. Multiple tickets may share the same `parent_id`, so no uniqueness constraint should prevent a group from having many features or a feature or group from having many tasks. Store revision rows when the specification or execution plan changes so approval state can be tied to the current plan.

### Backup and migration rehearsal

The [backup utility](../../scripts/workspace-backup.mjs) snapshots SQLite and can include referenced blobs from the adjacent `sdd-artifacts/` directory. Restore to a fresh private directory and verify the recovered tickets before switching workspaces.

Run the backup command from the repository root. It reads `SDD_DB` when set and otherwise uses `.sdd-space/workspace.sqlite`. Use an existing private destination directory. The snapshot includes committed data in the SQLite write-ahead log and the command refuses to replace an existing destination.

```sh
mkdir -p .sdd-space
pnpm sdd:backup .sdd-space/pre-upgrade.sqlite
pnpm sdd:backup .sdd-space/pre-upgrade-rehearsal.sqlite
SDD_DB="$PWD/.sdd-space/pre-upgrade-rehearsal.sqlite" pnpm sdd ticket list --json
```

Opening the rehearsal database with the upgraded CLI runs the forward migrations in a transaction. The migration fixture verifies rollback after an injected startup failure and successful retry. Check that the rehearsal contains the expected tickets before upgrading the live database. For recovery, stop all connections to the live database, make a copy of the retained backup in a private directory, and point the previous CLI and server at that copy using `SDD_DB`. Back up attachments and any separately configured vault state using their own storage locations.

To rehearse recovery with artifacts, use new paths under an existing private
parent directory:

```sh
pnpm sdd:backup --bundle .sdd-space/recovery-bundle
pnpm sdd:restore .sdd-space/recovery-bundle .sdd-space/recovery-rehearsal
SDD_DB="$PWD/.sdd-space/recovery-rehearsal/workspace.sqlite" pnpm sdd ticket list --json
```

The database contains the encrypted credential records. Retain the original
vault key through your separate credential recovery procedure. For a
file-backed key, set `SDD_MASTER_KEY_FILE` to the private recovered key
file when starting the restored workspace. For a secret-manager key, supply
`SDD_MASTER_KEY` through that same manager. The bundle covers SQLite
and SDD artifact blobs. Keep the project checkout, configuration files, and
any separately configured attachment stores with your recovery materials.

Inspect [workspace database initialization](../sdd/persistence/workspace-database.ts) for the current SQLite schema. Rehearse changes against a copy. Keep the original backup for recovery.

## CLI and Agent Interface

Run these commands from the repository root. Use `pnpm sdd --help` for workspace commands and `pnpm sdd ticket --help` for ticket commands.

```bash
pnpm sdd ticket list
pnpm sdd ticket smart-search "<query>" --parent-for task --json
pnpm sdd ticket smart-search "<query>" --type task --kind bugfix --json
pnpm sdd ticket detect-kind "<text>" --json
pnpm sdd ticket get <ticket-id>
pnpm sdd ticket create --type task --title "Implement approved behavior"
pnpm sdd ticket create --title "Document the use case" --type feature --parent-id <group-ticket-id>
pnpm sdd ticket create --title "Fix the reported behavior" --type task --kind bugfix --parent-id <feature-ticket-id>
pnpm sdd ticket create --title "Implement the source requirement" --type task --source-type jira --source-id PROJ-123 --source-snapshot <text>
pnpm sdd ticket create --type group --title <feedback-group>
pnpm sdd ticket update <ticket-id> --kind <kind>
pnpm sdd ticket delete <ticket-id> --description <text> --quiet
pnpm sdd ticket delete <ticket-id> --cascade --description <text> --quiet
pnpm sdd ticket activity --limit 50 --before <event-id> --json
pnpm sdd ticket approve <ticket-id> --description <text> --quiet
pnpm sdd ticket comment <ticket-id> --comment <text> --actor user --quiet
pnpm sdd ticket questions <ticket-id> --category <requirement|design|technical|operations> --questions <text> --description <text> --dry-run --quiet
pnpm sdd ticket questions <ticket-id> --category <category> --question <number|exact-text> --answer <text> --actor <name> --quiet
pnpm sdd ticket questions <ticket-id> --clear --category <category> --quiet
pnpm sdd ticket start <ticket-id> --description <text> --quiet
pnpm sdd ticket progress <ticket-id> --percent <0-100> --note <text> --description <text> --quiet
pnpm sdd ticket progress-log <ticket-id> --step <name|number> --step-status <pending|in_progress|completed|blocked> --description <text> --quiet
pnpm sdd ticket hold <ticket-id> --description <text> --quiet
pnpm sdd ticket local-review <ticket-id> --status <requested|changes_requested|confirmed> --description <text> --actor <name> --quiet
pnpm sdd ticket review <ticket-id> --description <text> --quiet
pnpm sdd ticket close <ticket-id> --description <text> --quiet
pnpm sdd ticket pr <ticket-id> --pr-url <url> --pr-status <status> --description <text> --quiet
pnpm sdd ticket pipeline <ticket-id> --pipeline-status <status> --pipeline-url <url> --description <text> --quiet
pnpm sdd ticket action-log <ticket-id> --action-type <type> --status <status> --url <url> --description <text> --quiet
pnpm sdd ticket events <ticket-id>
pnpm sdd skills --json
pnpm sdd workflows [--json]
pnpm sdd workflow [<name>] [--skill <skill-name>] [--json] [--set @workflow.json]
pnpm sdd ticket reload <ticket-id>
```

Use JSON output for agent-facing reads.

```bash
pnpm sdd ticket get <ticket-id> --json
pnpm sdd ticket smart-search "<query>" --json
```

JSON should include enough ticket, specification, plan, approval, status, Git, and event information for an agent to continue work without parsing HTML.

`smart-search` is a read-only agent discovery command. It should rank tickets by matches across title, source fields, raw requirement, specification, execution plan, source snapshot, action items, and branch. Results should include the matched ticket summary plus parent and child summaries so agents can find related context without needing multiple follow-up reads. The JSON output is an object: `{ query, kind_detection, parent_for, parent_suggestion, results }`. Support `--parent-for <type>` to return only tickets that are valid parents for that ticket type and to populate `parent_suggestion`, such as `--parent-for task` when the agent is deciding where to link an implementation task. Also support `--type`, `--kind`, `--status`, and `--limit` for focused lookup. The same search is available to the UI as `GET /api/search?q=<text>&parent_for=task`.

`detect-kind` exposes the kind heuristic on its own so an agent can classify a request before creating a ticket.

The `approve` and `start` commands must apply only to `task` tickets. The `start` command must enforce the approval gate: if the current execution plan is not approved, fail with a clear message and leave the ticket unchanged.

Task tickets also carry a local review gate. `local_review` moves `pending -> requested` when the agent records what to review (`local_review_note` keeps the description), then `confirmed` or `changes_requested` by the user (UI action or CLI with `--actor user`). `add-commit` and `pr` must fail for task tickets unless `local_review` is `confirmed` or `skipped`; `--skip-local-review <reason>` sets `skipped` and records `ticket.local_review_skipped` so an explicit user instruction stays auditable. A specification or execution-plan change re-arms the gate: `local_review` returns to `pending` so the work that follows gets its own review, even when the task already has commits. Only a `closed` or `cancelled` ticket is left alone. Each transition records `ticket.local_review_<state>`.

The `comment` command appends a timestamped user comment and should not change approval state by itself. The `questions` command stores open questions as classified sections (`## <Category> — for <audience>`), replacing only the section for the given `--category`, and moves the ticket to `hold`. Categories and their content rules: `requirement` (BA / Product Owner) and `design` (Designer / UX) must not contain code evidence (file paths, identifiers, method calls, stack traces, SQL, endpoints, implementation terms); `technical` (Tech Lead / Developers) should cite evidence and gets a warning when it does not; `operations` (DevOps / Admin / PM) may reference systems. Every category rejects secret values. `--dry-run` validates without writing. `--question <number|exact text> --answer <text|@file>` inserts an attributed answer directly below the matching top-level list question and records `ticket.question_answered`, including the number of unanswered questions left. `--clear [--category]` removes a question-and-answer section and records `ticket.questions_cleared`; it is no longer the normal answer path. The `ticket.questions_opened` payload carries `category`, `audience`, `count`, and lint `warnings` so notifications and plugins can route each section to the right people. Agents should use any available human-notification skill or tool after writing open questions; if none exists, the current conversation is the fallback notification channel.

Status-changing commands should accept `--description <text|@file>` so agents can explain why a ticket moved. `progress-log` records implementation activity, optionally updates a derived checklist step, records `ticket.progress_logged`, and produces no CLI output by default unless `--json` is requested. When `--step-status` is given without `--percent`, `progress_percent` is recomputed as completed steps over total steps.

For [agent setup](../../public/README.md#connect-an-ai-coding-agent), configure the workspace MCP server separately from native hooks. See the [Antigravity lifecycle](../../public/README.md#google-antigravity) for assignment, prompt and tool events. Hooks do not sandbox shell commands or file access.

The local workspace MCP mode (`sdd-mcp --workspace`) exposes typed ticket and skill tools over stdio using the same ticket service and database as the CLI and UI. Agents use the workspace ticket tools. Approval, review confirmation and deletion remain human operations.

## Local UI

The UI should provide:

- Kanban board
- ticket type and kind badges
- search across title, type, kind, source, branch, specification, and execution plan
- simple filters for type, kind, status, and review state
- grouping by status, type, kind, review state, branch, or parent
- ticket creation with an optional kind (auto-detected for tasks when left blank)
- confirmed ticket deletion from the detail page, with cascade when children exist
- drag-and-drop between any status columns, with server-side target-status validation
- ticket detail view
- workspace instruction editor for root `AGENTS.md` and `PROJECTS.md`, with Markdown preview, missing-file creation, and stale-write protection
- folder-tree hierarchy List tab for scanning `group -> feature[] -> task[]` as nested tickets using the same filters as the Kanban board
- horizontal draggable Graph tab for visualizing `group -> feature[] -> task[]` hierarchy with visible type-specific styling, contained viewport zoom, and enough zoom-out range for large trees
- Markdown rendering
- ticket status
- review and approval state
- pending-approval user comment form
- open questions
- task-only execution plan display and editing
- Git trace
- PR, pipeline, and action trace
- activity history
- activity logs page with cursor-based infinite scroll (50 events per page, newest first, older pages fetched with `before`)
- realtime notifications that name the event, ticket code, title, type, kind, actor, and change details, and open the ticket on click

Use Socket.IO for lightweight realtime refresh. The server keeps the id of the last emitted event and, after every API mutation and on a 500 ms poll of the event tail (which picks up CLI writes), emits one message per new `ticket_events` row:

```js
io.emit("tickets:changed", {
  id,
  ticket_id,
  type,
  actor,
  payload,
  created_at,
  ticket_exists,
  ticket_title,
  ticket_type,
  ticket_kind,
  ticket_status,
  source: "api" | "sqlite",
});
```

Because every mutation writes an event, the event tail is the only notification source; API and CLI changes never double-emit. The UI shows a toast per event, debounces the board refresh, and returns to the board when the currently opened ticket is deleted elsewhere.

The UI may approve task tickets and move tickets through the local API, but supported status validation and approval gating should remain in the server/CLI layer. In ticket detail views, expose status movement through a status select at the top of the page instead of rendering separate status-transition buttons.

Ticket detail should render the editable form only after the user chooses Edit. `execution_plan` is an implementation artifact and should only be displayed or edited for `task` tickets; `group` and `feature` detail views should focus on the product specification, source metadata, hierarchy, status, activity, and trace fields.

Expose a global activity endpoint and page from server-managed ticket events. Agents should not need to call a separate command to record UI activity logs.

### UI Stack

- `components.json` at the package root configures shadcn/ui (`new-york` style, Tailwind v4 CSS variables, `@/` alias to `ui/src`). Add primitives with `pnpm dlx shadcn@latest add <name>` from `sdd-space/`; generated files must import `cn` from `@/lib/utils`, not from a third-party `cn` package.
- Theme tokens live in `ui/src/styles.css` as light and `.dark` CSS variables mapped through `@theme inline`. This is the only handwritten CSS; everything else stays in Tailwind utility classes. `next-themes` toggles `.dark` on the root element with system detection.
- Ticket tones (type, kind, status) live in `ui/src/lib/styles.ts` as `Tone` keys with light and dark class sets. Use `tone(name).badge|fill|accent|text|soft` instead of inlining color classes.
- ReactBits components are vendored under `ui/src/components/reactbits/` (`CountUp` for stat tiles, `SpotlightCard` for ticket cards, adapted to theme tokens). Add new ReactBits pieces with `pnpm dlx shadcn@latest add https://reactbits.dev/r/<Name>-TS-TW.json`, then adapt hardcoded colors to tokens.
- Markdown fields (specification, execution plan, open questions, comments, action items, review notes, source snapshot) render through `react-markdown` with `remark-gfm` (tables, task lists, strikethrough, autolinks) and `remark-breaks` (single newlines become line breaks, matching how agents write). Element styling lives in `ui/src/lib/markdown.tsx` as a `components` map over theme tokens; raw HTML is never rendered.
- Notifications use `sonner`; create and edit forms open in `Sheet` side panels; destructive confirmation uses `AlertDialog`; ticket detail groups content in `Tabs` (Overview, Plan, Delivery, Activity).

## Current ticket-first flow and skill map

Ticket tools own persisted execution and knowledge history. Skills guide agent actions, and Markdown workflow documents describe stages and gates. The human selects ambiguous scope, approves the task revision and confirms local review separately.

```mermaid
flowchart TD
  A["Prompt or resumed intake"] --> B{"Existing task identified?"}
  B -->|No| C["Clarify scope, select a child or confirm a draft"]
  C --> D["Read ticket, graph, project rules, source and tests"]
  B -->|Yes| D
  D --> E{"Complete and fresh planning context?"}
  E -->|More pages| F["Continue from last event ID"] --> E
  E -->|Stale or conflicting| G["Resolve conflict or restart read"] --> D
  E -->|Yes| H{"Next planning action"}
  H -->|Specification| I["Write scenarios, contracts and acceptance criteria"] --> D
  H -->|Plan| J["Write steps, Git references and expected test results"] --> D
  H -->|Ready| K{"Human plan review"}
  K -->|Revise| D
  K -->|Approved| L["Prepare checkout and assignment"]
  L --> M["Start or resume checkpoint and compare Git diff"]
  M --> N{"Approved approach still fits?"}
  N -->|No| D
  N -->|Yes| O["Baseline, then Red, Green and refactor per behavior"]
  O --> P["Log progress and refresh context"]
  P -->|More steps| M
  P -->|Steps complete| Q["Regression checks and review assignment on clean candidate"]
  Q --> R{"Pinned verification and agent review pass?"}
  R -->|Fix| M
  R -->|Pass| S["Request local review of verified candidate"]
  S --> T{"Human decision"}
  T -->|Pending| U["Wait"] --> T
  T -->|Changes| M
  T -->|Confirmed| V["Authorized delivery, evidence and closure"]
```

Use `use-sdd-space` for intake and recovery, `clarify-decisions` for open questions, `spec-driven-development` for scenarios, `prepare-git-worktrees` for scoped checkouts, `task-execution` for execution and `review-worktree` for agent review. For enrolled implementation work, reuse the changed checkpoint from Claude Code or Codex PostToolUse or Antigravity PreInvocation. Copilot refreshes on a prompt. A native session must receive its own current checkpoint before a step update. Send a fresh prompt or restart to recover a stale session. Without native hooks resume with `ticket_assignment_context` or `ticket_agent_hook` using `step-resume`. Inspect `ticket_agent_evidence` for persisted checkpoints. A preflight decision or successful post-tool observation cannot replace verification.

### Retrieval and budget behavior

Current search selects one head per ticket, checks scoped links independently of ranking and bounds the complete compact JSON response. Use the [conflict procedure](../../.agents/skills/use-sdd-space/references/knowledge-and-workflow.md#conflict-checks). A line such as `SDD constraint {"subject":"grid","attribute":"columns","unit":"count","min":960,"value":3}` declares an inclusive interval. Different values with identical subject, attribute, unit and condition on overlapping ranges require clarification. Free text requires human judgment.

```mermaid
flowchart TD
  A[Current query or checkpoint] --> B[Check all scoped heads and links]
  B -->|Open link| C[Read exact endpoints and current heads]
  C --> D[Assess impact and obtain local user decision]
  D --> B
  B -->|Incomplete or uncertain| E[Clarify and correct scope or rules]
  E --> B
  B -->|Clear| F[Read required planning pages and compare proposal]
  F --> G[Recheck scope and evidence in managed write]
  G -->|Stale| B
  G -->|Valid| H[Apply remaining workflow gates]
```

History search is feature-scoped lexical ranking shared by workspace MCP, HTTP API, CLI, and graph search. The current graph route selects its first feature. Search has no embeddings or semantic retrieval. Branch expansion currently considers only lexical matches. Its byte counter covers result items and permits one oversized first result. The continuation hint repeats the request. Use exact ticket reads for omitted context. The separate ticket brief packs context with its own omission manifest.

```mermaid
flowchart LR
  Query["Agent or graph UI query"] --> Search["ticket_knowledge_search"]
  Search --> Rank["Rank exact ticket ID, phrase, field tokens, current revision and ticket type"]
  Rank --> Expand["Inspect incident revision links and report linked endpoint IDs"]
  Expand --> Flags["Return contradiction flag, current or historical status and source snapshot"]
  Flags --> Budget["Apply result limit and partial byte accounting"]
  Budget --> Result["Return results, revision IDs, expanded_revision_ids, truncated and next_call"]
  Result -->|more context needed| Next["ticket_get or ticket_branch_history with exact IDs"]
  Next --> Result
```

## Workspace: Instructions, Skills, And Workflows

SDD Space also manages the workspace-level files an agent follows: root instructions, installed skills, and task workflows. They stay as versioned files in the workspace; the tool reads them on demand and never copies their content into SQLite.

### Instructions

The Instructions page edits only the two allowlisted root files that control agent behavior: `AGENTS.md` and `PROJECTS.md`. `PROJECTS.md` may be absent and is created on first save. Each response includes a content hash; saves send that hash back and fail when the file changed after it was loaded, so edits from another agent or editor are not overwritten silently. Root file watching emits `workspace:changed` with `kind=instructions` so an open page can refresh or mark a dirty editor stale.

```text
GET  /api/instructions                    -> { root, instructions[] }
POST /api/instructions/:agents|projects  { content, expected_hash } -> saved document
```

### Skills

A skill is a directory under `.agents/skills/<name>/` with a `SKILL.md` containing frontmatter `name` and `description`. A skill can declare its workflow and capability metadata. The server exposes these routes:

```text
GET  /api/skills                       -> { root, targets, template, fingerprint, snapshot, skills[] }
POST /api/skills                       { name, description, title? }   create from .agents/templates/plugin-skill
GET  /api/skills/:name                 -> skill + content + documents[] (text files <= 256 KB) + targets
POST /api/skills/:name/save            { path, content }              write one text file inside the skill directory
POST /api/skills/:name/delete-file     { path }                       remove a file (never SKILL.md)
POST /api/skills/:name/link            { claude?: bool, codex?: bool } create or remove the .claude/skills and .codex/skills symlinks
POST /api/skills/:name/delete          { force? }                     remove the directory and its links; core skills need force
```

Each skill carries a `role` (`core` for the skills `AGENTS.md` routes to, `plugin` otherwise), `links` per agent, `warnings` when the frontmatter is missing or its `name` differs from the directory, and a content `hash` over every file. File paths are validated against traversal and limited to text extensions. `pnpm sdd skills [--json]` prints the same list.

### Workflows

A workflow is a Markdown document under `.agents/workflows/**/*.md`, so an agent can read it without any tooling and a team versions it with the repository. `.agents/workflows/` may hold as many as the project needs; a skill points at the one it runs through its own `workflow` frontmatter key, and the workspace default is the workflow whose frontmatter says `default: true`.

`base_branch` and `implementation_scope` are optional: a workflow that never touches Git leaves them out, and the document does not mention them. The document is the source of truth and round-trips losslessly through the editor:

Use the checked-in [planning workflow](../../.agents/workflows/task-planning.md) for a complete example. Each node uses a level-two heading and a metadata blockquote. A stage points to its next node or `end`. A branch names each condition and its target. A workflow node names a child workflow and its continuation. Canvas positions live in frontmatter and do not affect the workflow version.

A `workflow` node's `next` decides the shape of the call. A stage key means call and return: run that workflow with this ticket, then continue here, which is how `implementation` reaches `clarification` and comes back to `plan`. `end` means a tail handoff: the other workflow takes the ticket and this one is finished, which is how a planning flow can end by giving the ticket to an implementation flow. The explanation line under the metadata is generated from `workflow` and `next`, so it never drifts. A workflow node carries no gate, because the gates that matter live in the document it calls; it may still carry instructions, which are the context to hand over. Saving refuses a node that names no workflow, names one that does not exist, or names the document it belongs to; a hand-edited file reports the same things as warnings. Each analyzed workflow exposes `calls`, the documents it reaches, and `effective_gates`, the union of its own gates and those of the workflows it calls. Enforcement reads the effective set, which is what lets a flow be split without losing a gate: a task on `task-planning` is still refused a commit by the local review gate that now lives in `task-implementation`. A stage may name skill dependencies with `skills`. Stages can also declare `capabilities` for project-selected providers, such as requirement intake or repository exploration. Project bindings and provider availability determine which implementation is used. A stage naming a skill that is not installed is reported as a warning, never an error. Cycles are allowed and useful: `clarify` loops back to `plan`, and a local review that requests changes loops back to `implement`. Reachability from `start` decides what actually runs, so a node left off the path is inert without being deleted.

```text
GET  /api/workflows                  -> { root, source, default_workflow, workflows[], drift[] }
POST /api/workflows                  { name, title?, description?, copy_from? }   create by copying an existing one
GET  /api/workflows/:name            -> one workflow with its nodes, gates, warnings, and rendered document
POST /api/workflows/:name            { settings, start, nodes, ... }               validate and write the Markdown file
POST /api/workflows/:name/default    make it the workspace default
POST /api/workflows/:name/delete     remove the file (refused for the last workflow)
```

A task is stamped with the default workflow when it is created, so `get <ticket-id>` can answer with the workflow it follows, the stage it currently sits at, and that stage's instructions. That is how the flow reaches an agent that would otherwise plan straight from the ticket: the guidance arrives in the call every flow already makes first. The stage is claimed only where ticket state makes it unambiguous, namely an unapproved plan and an unconfirmed local review; a ticket that names no workflow says so instead of guessing. Writing an execution plan on a task also lints it against the plan stage, warning on stderr when there is no top-level checklist item or no specification.

`pnpm sdd workflows` lists them; `pnpm sdd workflow [name]` prints the document an agent follows, `--skill <name>` resolves the workflow through that skill, `--json` returns the structure, and `--set <json|@file>` writes one. A pre-existing `.agents/workflow.json` from the JSON-based version is migrated to `.agents/workflows/implementation.md` on first use.

Gates are enforced per workflow, not globally: `start` checks plan approval only when a reachable stage of the ticket's workflow carries `gate: approval`, and `add-commit`/`pr` check the local review only when one carries `gate: local_review`. `ask_user` is an instruction, not an enforced gate. `start --workflow <name>` picks the workflow for a task; otherwise the ticket's own workflow, then the workspace default, applies.

### Where Workflows Come From

The ordered steps used to live inside skill files. They now live in `.agents/workflows/`, and each skill is a few lines naming the workflow it runs:

| Workflow              | Skill                   | What it covers                                                                        |
| --------------------- | ----------------------- | ------------------------------------------------------------------------------------- |
| `task-planning`       | `task-execution`        | Ticket intake, exploration, specification, execution plan, approval, then the handoff |
| `task-implementation` | (handed off to)         | Branch, implement, verify, local review, commit, PR, close                            |
| `documentation`       | `spec-driven-development`   | Product notes to a `group` with its `feature` children                                |
| `codebase-bootstrap`  | `map-product-features`  | Repository exploration to an inferred `group -> feature[]` tree                       |
| `clarification`       | `clarify-decisions`     | Reasoning, audience classification, recording, channel delivery, storing answers      |
| `design-extraction`   | `extract-design-system` | Reading existing UI sources into `DESIGN.md`                                          |

The split to keep when editing any of it:

- **Skill**: the name and description the runtime surfaces, plus the workflow it runs. Nothing procedural, so it cannot drift from the behavior.
- **Workflow document**: the stages, gates, branches, and the instructions for each stage. Invariants that hold across every stage of that one flow go in its intro.
- **Reference** (`.agents/skills/<skill>/references/`): lookup material too long for a stage, kept next to the skill that owns it so the UI can edit it like any other skill file. A workflow links to it, including across skills when two flows share one, as `codebase-bootstrap` does with the product specification templates.
- **AGENTS.md**: routing and workspace-wide invariants.

A skill counts as part of the flow, and is protected from deletion, when it runs a workflow that exists, a stage names it in `skills`, or a workflow document links into it. That last rule is what makes `use-sdd-space` part of the flow: it guides the agent through the Knowledge Graph and supported tools while letting the active workflow govern checkpoints. Its ticket reference documents the ticket-service contract.

### Reload

Agents do not watch files, and most file changes must not disturb work in flight. Only changes the user makes **in the SDD Space UI** count as a reason to reload:

- Every workflow or skill mutation that arrives through the API inserts a `workspace_revisions` row (`kind`, `name`, `change`, `actor`, `summary`). Edits from git, an editor, or the agent itself write the same files without inserting a row, so they never interrupt a running task.
- `start` stamps the task with `workflow_name`, `workflow_version`, and the latest revision id.
- Every ticket-scoped mutation compares that stamp with the revision table and prints a stderr warning while the task is behind: `the user changed the workspace since SDD-12 started: workflow implementation (updated); skill github-source (updated). Run pnpm sdd ticket reload 12 ...`. Stdout stays clean for `--json`.
- `pnpm sdd ticket reload <task-id>` lists what changed with each file path, prints the current workflow document, re-stamps the task, and records `ticket.workspace_reloaded`. `POST /api/tickets/:id/reload` does the same from the UI.
- Linking a skill to an agent folder is deliberately not a revision: it changes who can see the skill, not what it says.
- The server watches `.agents/` (`fs.watch`, recursive, 300 ms debounce) and emits `workspace:changed { kind, source }` so the Skills and Workflow pages refresh and show a toast for changes made outside the UI. API writes suppress the watcher for 1.5 s so a change is announced once.
- `GET /api/workflows` lists `drift`: in-progress, on-hold, or in-review tasks that have not seen the user's revisions.

### Agent Session Reminder

Reloading a _task_ is not the same as reloading an _agent session_. A session lists the installed skills when it starts, so a skill that was added, removed, or renamed is invisible to a session already running, no matter who changed it. That case needs a human action the CLI cannot perform, so the UI asks for it:

- The watcher records file-side changes as revisions with `actor = 'file'` (classified `created`, `updated`, or `deleted` by comparing against the roster the server holds), next to the `actor = 'user'` rows the API writes. Task drift reads only the `user` rows, so this never changes what interrupts a running task.
- `GET /api/workspace` returns `{ reminder, drift }`. The reminder lists the revisions newer than the acknowledged one, the skill and workflow names involved, and `needs_restart`, which is true only when a skill was created or deleted. `POST /api/workspace/ack` stores the latest revision id in `workspace_settings` so the banner stays dismissed across page loads.
- A banner at the top of every page says what changed and what to do: restart the agent session when a skill appeared or disappeared, otherwise carry on because edited skill content is read the next time an agent uses that skill and workflows are read per command. It always shows the `sdd ticket reload <task-id>` line for tasks already in flight.
- A UI write also lands on disk, so the watcher would report it twice. Suppression is per item and consumed by one burst of file events, which keeps an unrelated change made in the same moment visible.

### UI

- Instructions page (`/instructions`): cards for `AGENTS.md` and `PROJECTS.md`, side-by-side source editing and Markdown preview on desktop, stacked layout on mobile, missing `PROJECTS.md` creation, unsaved indicators, and stale-on-disk protection.
- Skills page (`/skills`): cards grouped by role, filter, per-agent link switches, the workflow each skill runs, warnings, and a New skill sheet.
- Skill detail (`/skills/<name>`): file list with add/delete, Preview (frontmatter as properties, GFM body) and Source (editor with save/revert, stale-on-disk banner), link switches, a Workflow selector that writes the `workflow` frontmatter, and confirmed delete (disabled for core skills).
- Workflows page (`/workflows`, `/workflows/<name>`): workflow picker, version and gate badges, drift panel, make-default and delete, and three tabs.
  - **Graph** is a node canvas in the spirit of n8n: pan, wheel zoom, drag cards to position them, drag from a card's bottom port onto another card to connect, click a connection to select and remove it, Add stage / Add branch / Add workflow / Tidy up, and an inspector beside the canvas for the selected node (title, key with reference-safe rename, gate, next or branch conditions, the skills it uses, Markdown instructions with a Write/Preview toggle, set as start, delete). Cards show the gate, the skill badges, and whether the stage carries instructions. Branch nodes show one port per condition with the condition as the edge label. Positions are saved to the document's `layout`.
  - **Stages** is the same workflow as an ordered list for keyboard editing: settings, then one card per node in flow order with title, key, gate, next, branch rows, a skill picker, and the instructions editor.
  - **Document** renders the saved Markdown file, which is exactly what `sdd workflow` prints.

## Validation

Independent deployed-host containment testing and release sign-off require separate evidence. Earlier baseline estimates and security verification results are available in Git at `d5317e3`, under `sdd-space/docs/`.

Define native tests during planning. Keep them in the target project's affected source module, next to the code under test or in the module's native test source set. Git snapshots and verification reports provide evidence; they do not replace tests checked in with the source. For refactoring, establish a passing characterization baseline and verify the same behavior at the public entry point after the change. For changed behavior, observe the expected assertion failure at Red, make the smallest Green change, then run the focused test after refactoring.

For managed behavioral verification, the project-owned adapter must execute the selected native tests on the Red, Green, and final Git snapshots. The recorded execution input identifies the adapter, selected cases, test inputs, and expected Red assertion. The verifier rejects missing or skipped cases, a mismatched assertion, a runner failure, and inconsistent exit status.

For a runtime ticket, use the review assignment environment and [the approved plan's TDD inputs and native reporter](../../public/README.md#managed-native-tdd-inputs). Supply absolute paths to clean Red and Green checkouts in the snapshot JSON.

```sh
pnpm sdd tdd-check --ticket 42 --input /absolute/path/to/snapshots.json
```

For standalone replay use the execution contract below. It cannot unlock runtime review.

```sh
pnpm sdd tdd-check --root <final-checkout> --input <execution.json>
```

Run the repository checks from the root. The workspace, contract, and smoke suites can require loopback listeners.

```sh
pnpm install --frozen-lockfile
pnpm sdd:check
pnpm --filter sdd-space test:workspace
pnpm sdd:test:contracts
node --test benchmark/run-retrieval.test.mjs
pnpm sdd:build
pnpm sdd:test:local
```

Tests live under `sdd-space/tests/`, organized by the source modules they exercise. Test-only fixtures live in `tests/fixtures/`. The production build and release consume runtime entry points and assets.

- Workspace coverage includes ticket approval and invalidation, SQLite migration, snapshot recovery, workflow round-tripping, and LAN authentication. [Workspace migration regression](../tests/cli/database-baseline.test.ts)
- [Benchmark runner tests](../../benchmark/run-retrieval.test.mjs) exercise retrieval, intake and planning. See [three-profile replay](../../benchmark/README.md) for thresholds, repeated runs and limitations.
- The local smoke test starts the built application with private temporary SQLite state and exercises CLI, HTTP, MCP, and the Kanban shell. [Local smoke test](../tests/scripts/local-smoke.test.mjs)

Record the exact candidate snapshot, configuration and input revisions, commands, and outcomes. Include every failure by name and distinguish host restrictions from observed application failures. Use the production build for UI checks and the release build to verify distribution packaging.

### Workflow engine delivery

SDD creates `sdd.workspace.json` on startup. `sources` lists workspace-relative Git roots. Each field in
`approvals` controls whether its gate waits for a person. Set `local_review` to `true` to review the
verified worktree before publishing. Set `pr_review` to `true` to review the pull request before merging.
The engine uses the final Git commit verified by TDD for publication.

The same workspace-global file can pin the SQLite location so launchers, MCP and the server use one database
without passing `SDD_DB` on every invocation. Relative paths resolve from the workspace root and absolute paths
are supported for a database kept outside the checkout. `SDD_DB` remains a process-level override for recovery
and isolated verification.

Set the optional `delivery.command` to the workspace's provider command. For example, a workspace using GitHub
can configure the bundled adapter with an authenticated `gh` CLI.

```json
{
  "version": 1,
  "sources": ["source/inventory"],
  "approvals": { "sdd_review": true, "local_review": true, "pr_review": true },
  "storage": { "database": ".sdd-space/workspace.sqlite" },
  "delivery": {
    "command": [
      "node",
      "/absolute/path/to/sdd-space/sdd/interfaces/delivery/github.mjs",
      "owner/inventory",
      "main",
      "origin"
    ]
  }
}
```

The provider reads one JSON request from stdin in the ticket worktree. An `ensure_pr` request includes
`idempotency_key`, `run_id`, `ticket_id`, `title`, `commit`, `branch`, `repository`, `checkout`,
and `base_commit`. Publish that commit on the given branch and find or create its open pull request.
Return JSON with string `id`, HTTP(S) `url`, exact `head` commit and `state: "open"`.
For `merge_pr` the request also includes the published `pull_request`. Merge only its expected commit.
Return the same identity with `state: "merged"` and a provider-confirmed `merge_commit`. The provider
must look up the result on retries, including when it merged successfully before the caller received a response.

The ticket's Plan tab shows workflow events and delivery gates. A local user can also record a delivery decision with
`pnpm sdd workflow-gate --run-id <run> --gate-id <id> --target-ref '<target>' --decision approve`.
Use `reject` to decline the candidate. After a decision, the harness continues the same workflow run.

Follow-up prompts in an active harness session reuse that run's checkpoint. Use an explicit run ID or an
active ticket ID to resume it in another session. Start a separate request in the same session with
`New request:` or `Yêu cầu mới:` before the request text.

During Intake, compare likely groups and existing tickets against the request. When an existing group fits, ask the
user whether to link it or create a separate group. The local user records the choice with
`pnpm sdd agent-intake confirm <handle> <group-id|create-group|standalone>`. For the group-creation choice,
`workflow_group_create` creates or returns one group for the run. Use that group ID as the task's `parent_id`.

For independent plan steps, set `parallel_group`, `depends_on`, `write_scope`, and `acceptance_ids` in the
plan. `workflow_parallel_prepare` returns a compact task and a dedicated worktree for each ready step in a wave.
A harness can use the returned task with its own subagent and submit the resulting commit to
`workflow_parallel_integrate`. Alternatively, configure `parallel.command` and call `workflow_parallel_execute`.
The command receives a single task as JSON on stdin in its isolated checkout. It implements and tests that step,
then returns `{"commit":"<full Git commit>"}` on stdout. SDD launches up to four workers together, validates each
clean commit against the step's write scope and integrates it into the ticket worktree. Final native TDD and
verification run on the integrated candidate.

### Features spanning subprojects

Use `sources` in `sdd.workspace.json` to identify the checkout or its containing directory. During SDD,
inspect the tracked workspace and module manifests and the build and test boundaries to find the affected
subprojects. Recorded project paths are relative to the discovered Git root. The runtime pins the layout
to the inspected revision.

Keep the product specification and rolled-up status on the feature. Use one integration task and workflow
run per Git root. Each implementation task ticket belongs to the feature and holds its own plan with
scope, project rules, referenced acceptance criteria, contracts, task dependencies and native verification.
The integration task references the implementation ticket IDs and specifies the integrated checks. A
changed contract has one producer, and dependent tasks use the commit verified and integrated for it. See the
[subproject plan fields](../../.agents/skills/spec-driven-development/references/ticket-templates.md#subproject-task-plans)
for the plan format and cross-repository pins.

Every ready subproject task has an isolated assignment and worktree, including a wave of one. If host
dispatch is available, hand off the task returned by `workflow_parallel_prepare`. If a worker command is
configured, `workflow_parallel_execute` launches eligible disjoint tasks. With neither dispatch mechanism,
use the sequential assignment returned by `workflow_parallel_execute` and work in its checkout. Return
the clean child candidate with `{"commit":"…","snapshots":{"red":"…","green":"…"}}`. Host dispatch
submits the same commit IDs through `workflow_parallel_integrate` with the current run revision and step ID.

After all tasks integrate, run `sdd tdd-check --ticket <integration-task-id> --input <file>` with a JSON file containing
`{}` and the normal review assignment. The verifier replays the child snapshots, validates linked contract
pins and runs the approved contract, project regression and feature checks against the same clean candidate.
Then run the ordinary ticket verification and review gates. When delivery confirms the merge, the workflow
closes its implementation tasks and updates the feature's status.
