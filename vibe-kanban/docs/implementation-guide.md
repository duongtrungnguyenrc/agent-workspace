# Vibe Kanban Implementation Guide

## Purpose

This is a lightweight internal developer tool named `vibe-kanban` that gives coding agents a persistent Kanban workflow for implementation tickets.

The tool should help an agent and user trace an implementation through:

- raw requirement
- rewritten implementation specification
- source exploration
- execution plan
- user approval
- implementation progress
- Git commits
- pull requests
- pipelines and external actions
- user review comments
- open questions
- activity history
- global activity logs

Keep the implementation deliberately small and local to the project.

## Scope Boundaries

Use local-first building blocks:

- SQLite for persistence
- a local Express HTTP server
- React 19, Vite, TypeScript, and Tailwind CSS v4 for the UI, with shadcn/ui components (`radix-ui`, `class-variance-authority`, `lucide-react`, `sonner`) as the component layer and a few ReactBits pieces for motion accents
- Node.js scripts for the agent CLI and local server
- lightweight Socket.IO events for realtime UI refresh
- straightforward SQL instead of an ORM, unless the host project already uses one
- every connection opens SQLite with `journal_mode = WAL`, `busy_timeout = 5000`, and `synchronous = NORMAL`, so the long-lived server connection and short-lived CLI commands can overlap without "database is locked" failures; the server never watches the database file's mtime (WAL writes do not change it) and logs, rather than dies on, a failed poll or request

Do not introduce Python, external databases, cloud queues, microservices, or broad project-management features. Authentication is required only when the explicitly configured network mode exposes the gateway beyond loopback; local-only mode remains the default.

Keep the CLI under `cli/*.mjs`: `index.mjs` owns process startup, `args.mjs` owns help and argument parsing, `commands.mjs` owns command dispatch, `output.mjs` owns human-readable rendering, `errors.mjs` owns CLI errors, and `domain.mjs` owns shared domain and persistence operations. Keep the Express runtime under `server/*.ts`: `api.ts` owns Express API routes, `http.ts` owns static SPA delivery and HTTP error handling, `watchers.ts` owns workspace file watching, and `index.ts` composes Express, HTTP, Socket.IO, polling, and shutdown. The server receives domain dependencies from `domain.mjs` so CLI and API behavior cannot drift.

`vibe-kanban` stores source-ticket references and snapshots; it does not need to fetch or understand Jira, GitHub, Linear, or other external issue systems. Agents should use the source-specific skill or tool the user provides, then store the discovered snapshot on the Vibe Kanban work ticket.

## Agent Gateway Architecture

The gateway extends Vibe Kanban as a local control plane. It does not replace ticket approvals, workflows, skills, Git trace, or local review. It adds two execution paths behind shared routing, persistence, security, realtime, and usage contracts:

```text
OpenAI-compatible client ─┐
Agent Console UI ─────────┼─> Express gateway ─> route evaluator ─> model provider adapter
Approved task dispatch ───┘                       │
                                                 └─> agent runtime adapter ─> Codex / Claude Code

SQLite <─ repositories/state machines <─ gateway services ─> Socket.IO <─ React UI
                         │
                         └─> encrypted credential vault (master key stored separately)
```

### Component Boundaries

- `server/gateway/contracts.ts` is the shared vocabulary for providers, models, aliases, policies, runtime sessions, workspace permissions, stream events, tool activity, usage, and public errors.
- Provider adapters are stateless request/stream translators. They receive a resolved credential only for the duration of an outbound request and emit normalized gateway events.
- Agent runtime adapters supervise stateful child processes such as Codex and Claude Code. They own launch, input, output, prompts, tool/command activity, cancellation, resume metadata, and process cleanup, but do not decide whether a task is approved.
- The route evaluator is pure: it receives provider/runtime health, capabilities, policy, concurrency, and budget state and returns candidates, exclusions, the selected target, and a human-readable reason.
- Repositories own SQLite access. Services own lifecycle rules and call repositories transactionally; Express and Socket.IO handlers do not issue gateway SQL directly.
- The React UI consumes public DTOs and ordered events. It never receives upstream authorization headers, plaintext credentials, the vault master key, or unrelated child-process environment values.

### Trust Boundaries

Local-only mode binds to loopback and is the default. Network mode is an explicit operator setting and adds authentication consistently to the UI, REST APIs, OpenAI-compatible proxy, Socket.IO handshake, and agent-control actions. Enabling a non-loopback bind without configured authentication must fail closed.

Coding-agent sessions may receive full workspace access because that is an explicit product requirement. Every launch must persist the canonical workspace root, permission mode, network mode, runtime, route, ticket, and initiating user before the process starts. The runtime adapter must reject unresolved or escaping workspace paths and must pass only an allowlisted environment plus the credentials needed for that run.

Credentials entered in the UI cross into the trusted server only over the authenticated connection. The server encrypts them before persistence. SQLite stores ciphertext, nonce, algorithm/version, and masked metadata; the master key lives outside the database and normal workspace export. Read APIs return only label, presence, version, and timestamps. Logs, errors, ticket events, gateway events, and Socket.IO payloads pass through centralized redaction before storage or broadcast.

### Credential And Network Security

The local threat model assumes workspace files, exported SQLite databases, browser state, logs, and realtime payloads may be inspected independently. They must not reveal provider credentials or reusable session tokens. An attacker who can read both the running user's external master-key file and the database is outside this boundary, as is a fully compromised operating-system account.

- Credentials use AES-256-GCM with a fresh 96-bit nonce and authentication tag per write. SQLite stores only ciphertext, nonce, tag, algorithm, key version, a short non-secret display hint, and timestamps.
- The master key comes from a 32-byte base64/hex `VIBE_KANBAN_MASTER_KEY`, `VIBE_KANBAN_MASTER_KEY_FILE`, or a generated `~/.config/vibe-kanban/master.key` file with mode `0600`. It never enters SQLite or API responses. Missing or mismatched keys fail decryption explicitly; file-backed keys can be rotated after all values decrypt successfully, retaining a `.previous` recovery key that the operator removes only after validating the new database/key pair.
- Credential values exist in process memory only while sealing them or while a provider/runtime callback executes. List and mutation responses expose masked metadata, never plaintext. Deletion is irreversible unless the operator separately backed up both database and matching master key.
- LAN mode, bind host, allowed origins, password verifier, and session lifetime are operator settings. Loopback mode is the default. A non-loopback bind fails at startup unless LAN mode and a password verifier are both configured.
- Password verifiers use scrypt with a random salt. Login creates a random opaque token, stores only its SHA-256 hash, and sends the plaintext token in an HttpOnly, SameSite=Strict cookie. Explicit non-browser login may return the one-time bearer value instead; later read APIs never expose it. Password replacement revokes active sessions.
- When LAN mode is active, the same authentication middleware protects ordinary APIs, gateway/proxy paths, agent controls, and Socket.IO handshakes. Cookie-authenticated mutations additionally require a same-origin or explicitly allowed Origin. Login attempts are rate limited, and security-sensitive mutations and failures are written to the redacted audit log.
- Network configuration changes take effect after restart so the listener and Socket.IO origin policy cannot drift from the displayed configuration. TLS termination remains an operator responsibility when LAN traffic leaves a trusted machine or network.

### Lifecycle State Machines

Proxy requests and agent sessions use separate state machines from `server/gateway/state-machines.ts`.

```text
proxy: queued -> routing -> connecting -> streaming -> completed
          |         |           |            └──────> failed/cancelled
          └─────────┴───────────> failed/cancelled

agent: queued -> starting -> running <-> waiting_for_input
                    |          |               |
                    |          └-> stopping -> cancelled/completed/failed
                    └────────────> interrupted/orphaned -> starting/cancelled

lease: pending -> leased -> running -> completed/failed/cancelled
                    └────────────> expired -> pending/cancelled
```

Terminal states are immutable. Automatic provider fallback is allowed only before any output or side effect makes a retry unsafe. Every state change is idempotent by run/session id and expected prior state. On restart, durable records are reconciled with live child processes: resumable sessions become `starting`, missing processes become `interrupted` or `orphaned`, and expired leases return to the queue only when their idempotency key has not completed.

### Persistence Ownership

Gateway migrations remain in the SQLite domain and introduce narrowly owned tables:

```text
gateway_providers, gateway_models, gateway_routes, gateway_policies
gateway_credentials
gateway_conversations, gateway_messages
gateway_runs, gateway_run_events, gateway_usage
gateway_agent_sessions, gateway_tool_activity
gateway_execution_leases
gateway_auth_sessions, gateway_audit_events, gateway_limits
```

Provider/model/route configuration is independent from encrypted credential material. Conversations own ordered user/assistant messages. Runs own immutable sequenced events and incremental/final usage. Agent sessions own runtime process metadata and may reference a run, conversation, ticket, and workspace. Execution leases provide bounded concurrency and restart recovery. Ticket events store only gateway ids and summaries, never full transcripts, raw terminal output, or credentials.

Operations and safety behavior is documented in `docs/gateway-operations.md`. Limit enforcement runs before proxy connections and agent dispatch persistence. The Operations UI reads bounded SQLite aggregates and realtime invalidations; it does not add an external telemetry service.

Conversation APIs live under `/api/gateway`. Conversations own append-only, monotonically sequenced messages; their history response joins runs with session metadata, usage, tool activity, and durable events. Run creation accepts an optional idempotency key and a redacted context snapshot capped at 64 KiB. Event payloads are redacted, capped at 64 KiB, retained to the latest 1,000 events per run by default, and returned in sequence order.

Agent sessions reference a canonical workspace path and validated permission, network, and approval modes. Input requests are durable and idempotent by session/request id. Non-sensitive replies may wait for a runtime reconnect; sensitive replies fail closed unless a runtime is currently attached and persist only a redacted marker after delivery. On restart, unfinished sessions with a resume id become `interrupted`, while sessions without one become `orphaned`; the corresponding run and ordered status event are updated without replaying provider work.

Socket.IO emits each durable record as `gateway:event` with `{ runId, sequence, type, payload, createdAt }`. Clients reconnect with `gateway:catch-up`, passing `{ runId, after }`; the acknowledgement (or fallback event of the same name) returns events strictly after that sequence. Ticket activity stores only the linked run id, conversation id, and run kind.

### Routing And Compatibility

The public proxy initially exposes OpenAI-compatible model listing and streaming generation. A requested name may be a concrete model, a friendly route alias, or an automatic policy. Manual selection is pinned and cannot be silently overridden. Automatic policies may filter by capability, health, context window, tool support, availability, concurrency, and configured cost limits before applying fixed, fallback, or weighted selection.

`/v1/models` lists enabled concrete models, aliases, and policies. `/v1/chat/completions` supports SSE and buffered OpenAI-compatible responses while the server translates OpenAI- and Anthropic-compatible upstream streams into durable output, tool, usage, error, and completion events. Requests are abortable on disconnect, provider timeouts are bounded, malformed chunks fail explicitly, and automatic fallback is allowed only before the first output/tool/usage event. Idempotency keys replay completed durable output and reject duplicate in-flight work.

Every decision emits the evaluated candidates, exclusions, selected provider/model/runtime, policy version, and reason. Provider-specific formats are normalized into ordered events for status, route selection, output deltas, input requests, tool activity, workspace changes, usage, errors, and completion.

Routing policies are persisted independently from aliases and support fixed, capability-ranked, ordered fallback, and weighted strategies across model and runtime targets. The evaluator is pure and returns every considered candidate with its exclusion reason. It applies enabled/available/health state, capability and context requirements, active concurrency, and estimated-cost limits before selection. A manual target narrows evaluation to that target and is never silently replaced. Preview and decision-history APIs live under `/api/gateway/routing`.

### Provider Registry

Provider configuration is persisted separately from credential material. `gateway_providers` owns protocol, API base URL, credential reference, timeout, enabled state, and the last redacted health result. `gateway_models` owns upstream identifiers, context/output limits, streaming/tool/vision/reasoning capabilities, and optional USD per-million-token prices. `gateway_routes` maps a friendly alias to one concrete model; routing policies remain a separate concern.

Registry APIs live under `/api/gateway`: registry listing, provider/model/alias CRUD, provider health probes, and model-or-alias resolution. Provider responses replace `credential_id` with masked vault metadata. Health probes resolve the secret only inside the outbound callback, refuse redirects, apply the configured timeout, and persist only status, latency, timestamp, and a redacted error. Editing a provider invalidates its previous health result. Alias resolution fails when the alias, model, or provider is disabled.

### Realtime And Usage

Gateway Socket.IO events use their own namespace or event prefix and never reuse `tickets:changed`. Each durable run event has a monotonically increasing sequence number so reconnecting clients request missed events before accepting live updates. High-frequency text and usage deltas may be coalesced for UI delivery, but durable ordering and final totals remain authoritative.

Usage records distinguish input, cached input, output, total tokens, latency, and estimated USD cost. Incremental values may update during a run; a terminal event settles final totals. Attribution includes provider, model, route/policy, runtime, conversation, ticket, and run so Operations can aggregate without copying prompt content.

### Coding-Agent Runtimes

Runtime adapters live under `server/gateway/runtimes/` and translate Codex JSONL and Claude Code stream-json into the same durable event, tool, usage, session, and cancellation contracts. The manager validates the persisted canonical workspace before launch, passes only an allowlisted host environment plus explicitly resolved run credentials, records the child PID and resume id, and escalates graceful termination to a forced kill after a bounded timeout. Server shutdown cancels every supervised child.

Codex launches through `codex exec --json` and resumes through `codex exec resume`. Claude Code launches through print-mode bidirectional stream-json and resumes with `--resume`. Runtime detection is read-only (`--version`), fixture-backed tests are the default, and real-runtime execution is operator-initiated so verification never spends provider tokens implicitly.

### Composer Tagging

`@`, `/`, and `$` open a picker in the agent composer. `@` names a file and keeps writing the bare path. `/` reaches everything the workspace owns — files, skills, workflows, and tickets — the way a command palette does. `$` is tickets alone: a ticket number is what people reach for most often and the hardest to pick out of a list of file paths, so it gets a character of its own. Both write a qualified token (`/skill:documenter`, `/workflow:task-planning`, `$ticket:42`, `/file:server/api.ts`) so a message still says what it pointed at months later.

`GET /api/mentions?trigger=&q=&workspace=` answers the picker. Files come from the named gateway workspace; skills, workflows, and tickets belong to the repository and answer before any workspace exists, so tagging a skill never creates one. `server/gateway/mentions.ts` owns trigger rules, ranking, and expansion; `server/gateway/mentions-catalog.ts` binds them to `listSkills`, `getSkill`, `listWorkflows`, `listTickets`, and the workspace file list, and refuses any path that resolves outside the workspace root.

Expansion happens in the runtime manager, not in the browser, so the same message tagged from the web UI, the CLI, or a phone reaches the agent carrying the same context. The conversation stores the message exactly as typed; only the copy handed to the runtime grows. A tagged skill, workflow, or ticket is appended in full under a `Tagged context` heading, because naming one is how a person says "follow this"; a tagged file is listed as a path, because the agent has file tools and pasting a repository into a prompt costs more than it is worth. Documents are capped per item and in total. A token that resolves to nothing is ordinary text and is left alone, and a catalog failure never costs the message. Each expansion records a `context.tagged` run event naming what was pulled in, so the transcript is not silent about it.

### Agent Questions

A run is not headless: whoever typed the message is at the console, and the gateway already carries a question to them and the answer back. Claude runs are launched with the Claude Code system-prompt preset plus a standing instruction to use `AskUserQuestion` when a decision is genuinely the person's, and to keep working on everything that does not depend on the answer. Codex raises the same thing through `item/tool/requestUserInput`. Both normalize to a `questions` input request.

The composer renders a question the same way whichever runtime asked it: option labels with their descriptions, multi-select where the question allows it, and a written answer where the runtime accepts one — always for Claude, and for Codex only when the question says so. A question with no options is answered by writing. The reply is recorded in the conversation as a reply, with a sensitive answer masked. `ui/src/components/agent-questions.ts` owns that normalization and the answer shaping.

### Turns And Sessions

A run being alive is not the same as an agent being busy, and the console has to tell them apart. Codex ends its session with the turn, so a finished answer leaves the run terminal. The Claude runtime keeps its input stream open on purpose, so the next message continues the same conversation instead of starting a new run — which means the run stays `running` after the agent has finished answering, and nothing in the event stream said otherwise. The console read that as work in progress and kept a Stop button, a `running` badge, and a blinking cursor on screen for an agent that had already replied.

A completed turn is therefore reported as a `turn.completed` run event, separate from the session's own status. `consoleWorking` in `ui/src/components/agent-console-model.ts` answers "is the agent mid-turn" by scanning back to the most recent turn boundary or sign of work; a run that has produced nothing yet is starting up, which counts as working. The Stop button and the status badge follow that, while the live run itself still decides where a follow-up is sent — so an idle session keeps the conversation rather than beginning a new one. A failed turn settles the session as before and reports no boundary.

### Codex Runs From A Home Vibe Kanban Owns

Codex reads `$CODEX_HOME/config.toml` for its provider, model, profile, and the MCP servers it should start. On a developer's machine that file describes how they use Codex by hand, and a run launched from here inherited all of it: a provider nobody selected, and MCP servers nobody asked a sandboxed run to spawn. Because runtimes are launched with a stripped environment, a host-configured provider also failed with `Missing environment variable: <NAME>` — which reads as though the credential vault were ignored, when in fact no provider was ever resolved for the run.

Codex runs are therefore pointed at a Codex home Vibe Kanban owns, beside its database at `.vibe-kanban/codex/`. It holds a `config.toml` that decides nothing and says why it exists, so what a run does is what the workspace, the provider registry, and the vault decided, passed on the command line. The person's own Codex setup is left untouched. `auth.json` is the exception: it is a credential Codex issues and refreshes and nothing here can reproduce it, so it is symlinked rather than copied — a run with no configured provider still authenticates as `codex login` left it, and a refreshed token lands back where Codex expects it. A file already present in the managed home is never replaced.

An operator who sets `CODEX_HOME` for the server has named the home to use, and it is honoured as-is; nothing is created behind them. That is the supported way to keep a hand-written Codex configuration, and it is the case where the fallback below still applies.

When a run resolves no provider and its Codex home does name one, the run carries exactly the one environment variable that configuration names — nothing else from the host environment, registered as sensitive so it is redacted from events and logs. When the variable is not set for the server either, the run records a `runtime.credential` notice naming the variable, the file, and the ways out, instead of leaving the person with the runtime's bare error. `server/gateway/runtimes/codex-config.ts` owns both the managed home and the reader: a deliberately small reader over three keys, where a file it cannot parse leaves the launch exactly as it was.

A resolved provider is never mixed with the host's. Codex speaks the OpenAI wire protocols, so an anthropic-compatible provider is one it cannot be told about: pairing it with the Codex runtime is refused at launch, naming the pairing, rather than falling through to whatever configuration would otherwise have been billed.

Threads started under a different Codex home cannot be resumed from the managed one. That is already handled: a resume the runtime rejects relaunches on a fresh thread carrying a digest of the conversation, and records why.

### Delivery Sequence

Implement gateway work in dependency order: contracts and state machines; credential/network security and provider registry; Codex/Claude runtime plus conversation persistence; proxy and routing; Agent Console; ticket dispatch; then operations, limits, regression, and recovery coverage. Each task remains independently approval-gated in Vibe Kanban.

## Ticket Types

Every ticket has a `type`. Keep the type set small and useful for agent planning:

```text
group
feature
task
```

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

A task requested without a ticket id or parent should be linked to the feature it belongs to. `smart-search --parent-for task` returns `kind_detection`, a `parent_suggestion` with `confidence` (`high`, `medium`, `low`) and up to three candidates, and ranked results. Ranking prefers `feature` parents for tasks, adds a bonus when every query token appears in the title, and halves cancelled tickets. The agent presents the proposed kind and parent to the user for confirmation before creating the task; a top-level task is created only after the user accepts it.

Use parent-child links for product-doc workflows:

```text
group ticket
  feature ticket[]
    task ticket[]  # created/upserted when implementation is requested
```

The `task` ticket is the approval and implementation unit. Store the execution plan that needs user approval on the `task` ticket. Parent `group` and `feature` tickets provide product context and should link to their child tickets.

Hierarchy is required only for product-doc tickets: `group` tickets are top-level and `feature` tickets must have a `group` parent. `task` tickets may be top-level when standalone or source-ticket driven, or may be linked under a `group` or `feature` when that helps review. Feedback or maintenance themes are ordinary `group` tickets (or `feature` tickets under an existing group) with tasks beneath them.

Story-definition workflows should stop at `group -> feature[]`. Do not generate task tickets or execution plans while turning an idea, feature map, or product note into product documentation. Codebases drift quickly, so task tickets should be created or updated only when the user asks to implement a `group` or `feature`; at that time the agent must scan the current codebase and create the smallest reviewable tasks with fresh execution plans.

## Ticket Lifecycle

Supported statuses:

```text
open
in_progress
hold
cancelled
in_review
closed
```

Typical flow:

```text
open -> in_progress -> in_review -> closed
```

Treat that flow as a convention, not a hard transition graph. The CLI, API, and drag-and-drop UI may move a ticket between any supported statuses because activity history records the previous status, next status, actor, timestamp, and description. Keep validation limited to whether the target status is one of the supported values.

## Approval Gate

Every ticket has a `user_reviewed` approval state that defaults to `false`. In the product-doc workflow, only `task` tickets are approved and started for implementation.

Allowed before task approval:

- inspect the ticket
- inspect the codebase
- use CodeGraph or other source exploration tools
- rewrite the raw requirement into an implementation specification
- create or revise the execution plan
- update ticket metadata and history
- when the requested implementation target is a `group` or `feature`, create or update child `task` tickets after source exploration and stop for review

Not allowed before task approval:

- modifying implementation code for that ticket
- beginning implementation work that changes the product or tests

If the execution plan changes after approval, set `user_reviewed` back to `false` and record an activity event. The user must approve the new plan before implementation continues.

Pending approval should allow user comments without approving the task. Store those comments on `user_comments` and record a `ticket.user_commented` event. When the agent has unresolved questions that block accurate planning or implementation, store them in `open_questions`, move the ticket to `hold`, and record a `ticket.questions_opened` event.

## Ticket Content

### Source Ticket

Store optional source context without trying to synchronize with external systems. Source tickets are human-managed requirements from Jira, another Kanban board, Linear, GitHub Issues, or similar systems. Vibe Kanban tickets are agent work tickets.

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

When a user provides one or more source tickets, the agent should fetch/explore those source tickets with the relevant user-provided skill or tool, then create or update one or more Vibe Kanban `task` work tickets. Do not create mirrored Vibe Kanban tickets solely to represent external source tickets.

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

Create the execution plan only after the user asks for implementation and after exploring the current source code. Use the project's available exploration tools, including CodeGraph when available, to understand architecture, execution flow, dependencies, affected code, existing abstractions, side effects, test coverage, and realistic implementation scope.

Do not generate an implementation plan purely from the ticket description.

Use top-level Markdown checklist items (`- [ ]` at column 0) as ordered, monitorable steps; indented checklist items are supporting detail and are not tracked. The tool derives plan-step rows from those items, preserves status when an unchanged label remains after editing, and supports `pending`, `in_progress`, `completed`, and `blocked`. `approve` fails when a task plan has no top-level checklist item. The plan should reference the actual repository structure and explain:

- what needs to change
- why it needs to change
- relevant files or modules
- implementation order
- dependencies
- tests to add or modify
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

Suggested tables:

```text
tickets
ticket_revisions
ticket_commits
ticket_events
ticket_plan_steps
```

Store `parent_id` on `tickets` to link `group -> feature[] -> task[]` when that hierarchy exists. Multiple tickets may share the same `parent_id`, so no uniqueness constraint should prevent a group from having many features or a feature or group from having many tasks. Store revision rows when the specification or execution plan changes so approval state can be tied to the current plan.

## CLI and Agent Interface

Expose simple commands an agent can use:

```bash
vibe-kanban list
vibe-kanban smart-search "<query>" --parent-for task --json
vibe-kanban smart-search "<query>" --type task --kind bugfix --json
vibe-kanban detect-kind "<text>" --json
vibe-kanban get <ticket-id>
vibe-kanban create
vibe-kanban create --type feature --parent-id <group-ticket-id>
vibe-kanban create --type task --kind bugfix --parent-id <feature-ticket-id>
vibe-kanban create --type task --source-type jira --source-id PROJ-123 --source-snapshot <text>
vibe-kanban create --type group --title <feedback-group>
vibe-kanban update <ticket-id> --kind <kind>
vibe-kanban delete <ticket-id> --description <text> --quiet
vibe-kanban delete <ticket-id> --cascade --description <text> --quiet
vibe-kanban activity --limit 50 --before <event-id> --json
vibe-kanban approve <ticket-id> --description <text> --quiet
vibe-kanban comment <ticket-id> --comment <text> --actor user --quiet
vibe-kanban questions <ticket-id> --category <requirement|design|technical|operations> --questions <text> --description <text> --dry-run --quiet
vibe-kanban questions <ticket-id> --category <category> --question <number|exact-text> --answer <text> --actor <name> --quiet
vibe-kanban questions <ticket-id> --clear --category <category> --quiet
vibe-kanban start <ticket-id> --description <text> --quiet
vibe-kanban progress <ticket-id> --percent <0-100> --note <text> --description <text> --quiet
vibe-kanban progress-log <ticket-id> --step <name|number> --step-status <pending|in_progress|completed|blocked> --description <text> --percent <0-100> --quiet
vibe-kanban hold <ticket-id> --description <text> --quiet
vibe-kanban local-review <ticket-id> --status <requested|changes_requested|confirmed> --description <text> --actor <name> --quiet
vibe-kanban review <ticket-id> --description <text> --quiet
vibe-kanban close <ticket-id> --description <text> --quiet
vibe-kanban pr <ticket-id> --pr-url <url> --pr-status <status> --description <text> --quiet
vibe-kanban pipeline <ticket-id> --pipeline-status <status> --pipeline-url <url> --description <text> --quiet
vibe-kanban action-log <ticket-id> --action-type <type> --status <status> --url <url> --description <text> --quiet
vibe-kanban events <ticket-id>
vibe-kanban skills --json
vibe-kanban workflows [--json]
vibe-kanban workflow [<name>] [--skill <skill-name>] [--json] [--set @workflow.json]
vibe-kanban reload <ticket-id>
```

Support JSON output for agent-facing reads:

```bash
vibe-kanban get <ticket-id> --json
vibe-kanban smart-search "<query>" --json
```

JSON should include enough ticket, specification, plan, approval, status, Git, and event information for an agent to continue work without parsing HTML.

`smart-search` is a read-only agent discovery command. It should rank tickets by matches across title, source fields, raw requirement, specification, execution plan, source snapshot, action items, and branch. Results should include the matched ticket summary plus parent and child summaries so agents can find related context without needing multiple follow-up reads. The JSON output is an object: `{ query, kind_detection, parent_for, parent_suggestion, results }`. Support `--parent-for <type>` to return only tickets that are valid parents for that ticket type and to populate `parent_suggestion`, such as `--parent-for task` when the agent is deciding where to link an implementation task. Also support `--type`, `--kind`, `--status`, and `--limit` for focused lookup. The same search is available to the UI as `GET /api/search?q=<text>&parent_for=task`.

`detect-kind` exposes the kind heuristic on its own so an agent can classify a request before creating a ticket.

The `approve` and `start` commands must apply only to `task` tickets. The `start` command must enforce the approval gate: if the current execution plan is not approved, fail with a clear message and leave the ticket unchanged.

Task tickets also carry a local review gate. `local_review` moves `pending -> requested` when the agent records what to review (`local_review_note` keeps the description), then `confirmed` or `changes_requested` by the user (UI action or CLI with `--actor user`). `add-commit` and `pr` must fail for task tickets unless `local_review` is `confirmed` or `skipped`; `--skip-local-review <reason>` sets `skipped` and records `ticket.local_review_skipped` so an explicit user instruction stays auditable. A specification or execution-plan change re-arms the gate: `local_review` returns to `pending` so the work that follows gets its own review, even when the task already has commits. Only a `closed` or `cancelled` ticket is left alone. Each transition records `ticket.local_review_<state>`.

The `comment` command appends a timestamped user comment and should not change approval state by itself. The `questions` command stores open questions as classified sections (`## <Category> — for <audience>`), replacing only the section for the given `--category`, and moves the ticket to `hold`. Categories and their content rules: `requirement` (BA / Product Owner) and `design` (Designer / UX) must not contain code evidence (file paths, identifiers, method calls, stack traces, SQL, endpoints, implementation terms); `technical` (Tech Lead / Developers) should cite evidence and gets a warning when it does not; `operations` (DevOps / Admin / PM) may reference systems. Every category rejects secret values. `--dry-run` validates without writing. `--question <number|exact text> --answer <text|@file>` inserts an attributed answer directly below the matching top-level list question and records `ticket.question_answered`, including the number of unanswered questions left. `--clear [--category]` removes a question-and-answer section and records `ticket.questions_cleared`; it is no longer the normal answer path. The `ticket.questions_opened` payload carries `category`, `audience`, `count`, and lint `warnings` so notifications and plugins can route each section to the right people. Agents should use any available human-notification skill or tool after writing open questions; if none exists, the current conversation is the fallback notification channel.

Status-changing commands should accept `--description <text|@file>` so agents can explain why a ticket moved. `progress-log` records implementation activity, optionally updates a derived checklist step, records `ticket.progress_logged`, and produces no CLI output by default unless `--json` is requested. When `--step-status` is given without `--percent`, `progress_percent` is recomputed as completed steps over total steps.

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

- `components.json` at the package root configures shadcn/ui (`new-york` style, Tailwind v4 CSS variables, `@/` alias to `ui/src`). Add primitives with `pnpm dlx shadcn@latest add <name>` from `vibe-kanban/`; generated files must import `cn` from `@/lib/utils`, not from a third-party `cn` package.
- Theme tokens live in `ui/src/styles.css` as light and `.dark` CSS variables mapped through `@theme inline`. This is the only handwritten CSS; everything else stays in Tailwind utility classes. `next-themes` toggles `.dark` on the root element with system detection.
- Ticket tones (type, kind, status) live in `ui/src/lib/styles.ts` as `Tone` keys with light and dark class sets. Use `tone(name).badge|fill|accent|text|soft` instead of inlining color classes.
- ReactBits components are vendored under `ui/src/components/reactbits/` (`CountUp` for stat tiles, `SpotlightCard` for ticket cards, adapted to theme tokens). Add new ReactBits pieces with `pnpm dlx shadcn@latest add https://reactbits.dev/r/<Name>-TS-TW.json`, then adapt hardcoded colors to tokens.
- Markdown fields (specification, execution plan, open questions, comments, action items, review notes, source snapshot) render through `react-markdown` with `remark-gfm` (tables, task lists, strikethrough, autolinks) and `remark-breaks` (single newlines become line breaks, matching how agents write). Element styling lives in `ui/src/lib/markdown.tsx` as a `components` map over theme tokens; raw HTML is never rendered.
- Notifications use `sonner`; create and edit forms open in `Sheet` side panels; destructive confirmation uses `AlertDialog`; ticket detail groups content in `Tabs` (Overview, Plan, Delivery, Activity).

## Workspace: Instructions, Skills, And Workflows

Vibe Kanban also manages the workspace-level files an agent follows: root instructions, installed skills, and task workflows. They stay as versioned files in the workspace; the tool reads them on demand and never copies their content into SQLite.

### Instructions

The Instructions page edits only the two allowlisted root files that control agent behavior: `AGENTS.md` and `PROJECTS.md`. `PROJECTS.md` may be absent and is created on first save. Each response includes a content hash; saves send that hash back and fail when the file changed after it was loaded, so edits from another agent or editor are not overwritten silently. Root file watching emits `workspace:changed` with `kind=instructions` so an open page can refresh or mark a dirty editor stale.

```text
GET  /api/instructions                    -> { root, instructions[] }
POST /api/instructions/:agents|projects  { content, expected_hash } -> saved document
```

### Skills

A skill is a directory under `.agents/skills/<name>/` with a `SKILL.md` whose frontmatter `name` and `description` are the whole contract (see `AGENTS.md`). The server exposes:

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

```md
---
name: implementation
description: Default workflow for turning an approved task into a reviewed pull request.
default: true
base_branch: develop
implementation_scope: source/**
start: intake
layout:
  intake: 40,0
---

# Implementation

> Start at `intake` and follow each stage's `next`. A branch chooses the next stage from its conditions; `end` finishes the task.

## Read the ticket and its source context

> key: `intake` · gate: `none` · next: `explore`

Instructions the agent must follow in this stage.

## Blocked on a decision only a human can make?

> key: `blocked` · type: `branch`
>
> - **Yes: scope, UX, data contract, or risk is unresolved** → `clarify`
> - **No** → `branch`
```

Rules for the format:

- One `## Heading` per node. The blockquote directly under the heading carries the structure; everything after it is the stage's instructions.
- Inline `key: value` pairs in the blockquote are read from backticks: `key`, `gate`, `type`, `next`, and `skills` (comma separated). Branch conditions are blockquote list items `- **label** → \`target\``.
- Generated lines (the "how to read this" sentence, the gate explanation) live inside blockquotes precisely so the parser ignores them and re-saving never duplicates them.
- `layout` in frontmatter holds canvas positions as `key: x,y`. Positions are presentation only and never affect the workflow version.
- `next: \`end\``(or no`next`) ends the task. The `version`is a short hash over settings, start, and nodes, so a`git pull` changes it the same way a UI save does.

A node is a `stage` (gate, one `next`, instructions), a `branch` (two or more labelled conditions, each with a target), or a `workflow` (runs another document):

```md
## Blocking questions

> key: `clarify` · type: `workflow` · workflow: `clarification` · next: `plan`

## Hand off to implementation

> key: `handoff` · type: `workflow` · workflow: `implementation` · next: `end`
```

A `workflow` node's `next` decides the shape of the call. A stage key means call and return: run that workflow with this ticket, then continue here, which is how `implementation` reaches `clarification` and comes back to `plan`. `end` means a tail handoff: the other workflow takes the ticket and this one is finished, which is how a planning flow can end by giving the ticket to an implementation flow. The explanation line under the metadata is generated from `workflow` and `next`, so it never drifts. A workflow node carries no gate, because the gates that matter live in the document it calls; it may still carry instructions, which are the context to hand over. Saving refuses a node that names no workflow, names one that does not exist, or names the document it belongs to; a hand-edited file reports the same things as warnings. Each analyzed workflow exposes `calls`, the documents it reaches, and `effective_gates`, the union of its own gates and those of the workflows it calls. Enforcement reads the effective set, which is what lets a flow be split without losing a gate: a task on `task-planning` is still refused a commit by the local review gate that now lives in `task-implementation`. Either kind may name the `skills` a stage hands off to. The shipped workflows leave it empty, because they pick a plugin by description at the decision point rather than hardcoding one; it exists for a project that has decided, for example a `channel` stage that always posts through that team's `teams-notify`. A stage naming a skill that is not installed is reported as a warning, never an error. Cycles are allowed and useful: `clarify` loops back to `plan`, and a local review that requests changes loops back to `implement`. Reachability from `start` decides what actually runs, so a node left off the path is inert without being deleted.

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

| Workflow              | Skill              | What it covers                                                                        |
| --------------------- | ------------------ | ------------------------------------------------------------------------------------- |
| `task-planning`       | `task-implementer` | Ticket intake, exploration, specification, execution plan, approval, then the handoff |
| `task-implementation` | (handed off to)    | Branch, implement, verify, local review, commit, PR, close                            |
| `documentation`       | `documenter`       | Product notes to a `group` with its `feature` children                                |
| `codebase-bootstrap`  | `doc-collector`    | CodeGraph scan to an inferred `group -> feature[]` tree                               |
| `clarification`       | `clarifier`        | Reasoning, audience classification, recording, channel delivery, storing answers      |
| `design-extraction`   | `design-collector` | Reading existing UI sources into `DESIGN.md`                                          |
| `github-issue-source` | `github-source`    | Reading a GitHub issue onto a work ticket and posting questions back                  |

The split to keep when editing any of it:

- **Skill**: the name and description the runtime surfaces, plus the workflow it runs. Nothing procedural, so it cannot drift from the behavior.
- **Workflow document**: the stages, gates, branches, and the instructions for each stage. Invariants that hold across every stage of that one flow go in its intro.
- **Reference** (`.agents/skills/<skill>/references/`): lookup material too long for a stage, kept next to the skill that owns it so the UI can edit it like any other skill file. A workflow links to it, including across skills when two flows share one, as `codebase-bootstrap` does with the documenter's templates.
- **AGENTS.md**: routing and workspace-wide invariants.

A skill counts as part of the flow, and is protected from deletion, when it runs a workflow that exists, a stage names it in `skills`, or a workflow document links into it. That last rule is what makes `vibe-kanban` part of the flow: it has no workflow because it is a contract rather than a procedure, and the stages link to it for the ticket model.

### Reload

Agents do not watch files, and most file changes must not disturb work in flight. Only changes the user makes **in the Vibe Kanban UI** count as a reason to reload:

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

When building the tool, verify the meaningful invariants:

- a new ticket starts unapproved
- implementation cannot start before plan approval
- changing the plan after approval invalidates approval
- pending approval accepts user comments without approving the task
- open questions move the ticket to hold, inline answers remain attached to their questions, and both remain visible on detail pages
- supported status moves work in both directions
- unsupported status values fail clearly
- JSON output contains enough state for agent continuation
- the UI refreshes ticket changes through Socket.IO notifications
- instruction APIs expose only `AGENTS.md` and `PROJECTS.md`, create a missing `PROJECTS.md`, and reject stale saves
- Git commit records can be associated with a ticket
- seeded sample tickets cover multiple ticket types and statuses
- task progress can be updated by agent command and reflected in the UI progress bars
- a task created without `--kind` receives a detected kind and the created event records the detection source
- `smart-search --parent-for task` ranks a matching use case above its parent story and returns a parent suggestion with confidence
- deleting a ticket with children fails without cascade, succeeds with cascade, and keeps `ticket.deleted` events in the activity log
- the activity endpoint paginates by cursor without gaps or duplicates
- CLI mutations reach connected browsers as full event notifications without duplicate emissions
- a workflow document survives save -> read -> save with an unchanged version, and generated gate lines are never duplicated
- a branch node round-trips its conditions and targets, and canvas positions land in `layout` without changing the version
- `start` stamps the workflow; a later UI edit makes the next ticket command warn, an editor or git edit of the same file does not, and `reload` clears the warning
- removing the `approval` or `local_review` gate from a workflow lifts the matching CLI check for tasks that run it, while tasks on another workflow stay gated
- skill file writes reject paths outside the skill directory and non-text extensions; `SKILL.md` keeps a `name` and `description`
- a skill pointing at a deleted workflow is reported as a warning rather than breaking the skill
