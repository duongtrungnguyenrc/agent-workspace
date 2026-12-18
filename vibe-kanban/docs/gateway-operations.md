# Gateway Operations And Upgrades

## Setup

1. Run `pnpm install` and `pnpm sdd:build` from the workspace root.
2. Start the local server with `pnpm sdd:serve`.
3. Configure providers in Settings. Give one an endpoint and a credential, which can be stored without leaving the form, then press **Load from provider** and pick the models it should offer. The variable names a runtime is launched with default from the protocol and sit behind a disclosure, since only a proxy with names of its own needs them. Without at least one model the console has nothing to select.
4. Open Operations for live usage, cost, health, routes, errors, and active sessions. Budgets and retention are configured under Settings > Limits & retention.

Loopback mode is the default. LAN mode requires authentication and an allowed origin. TLS termination remains the operator's responsibility.

## Compatibility

- `GET /v1/models` lists enabled models, aliases, and policies.
- `POST /v1/chat/completions` supports buffered and SSE OpenAI-compatible responses.
- The agent panel runs Codex or Claude Code with explicit workspace, network, and approval modes.
- Approved task tickets can dispatch primary, read-only specialist, and aggregation runs.

## The Agent Console

The agent docks beside the workspace rather than over it, the way an editor's assistant panel does. Nothing is blocked while it is open: there is no overlay and no focus trap, so the board stays scrollable and a ticket stays editable next to the conversation. Drag its left edge to resize it, and the width is remembered. On a screen too narrow to split, it sits over the page instead, still without blocking what is behind it. The button on the right of the app bar opens it, and appears only once a provider is configured and enabled, because without one there is nothing for a run to talk to. `/agent` still works as a direct link.

The console reads as a conversation rather than as a log, so working with an agent here feels like working with it in an editor:

- Your turn, the agent's answer as it is written, and each tool call as one line that settles from running into its result. Terminal output and routing notices stay collapsed.
- Runtime chatter is not conversation. What a runtime writes to stderr is kept only for a run that failed, where it is often the only explanation there is, and the same session or backend announced twice is shown once.
- Streamed events are applied to the transcript in place. A full reload is kept for the moments that change what you can do, such as a new input request or a terminal error.
- One composer handles everything. An approval shows the command or diff being approved with its decisions, a question set answers itself, and otherwise the same box sends a follow-up to a running agent or starts the next run with the current settings. Enter sends, Shift+Enter adds a line.
- A question is answered with a click. Choices that came with a structured request are offered as they are, and otherwise the numbered list an agent writes under its own question is read back as choices. Anything the agent marked as recommended is offered first and highlighted. Approvals and question sets keep their own controls instead.
- Session settings, the workspace, and the permission, network, and approval modes open from the gear beside the send button, next to where they are used, and a running agent keeps the workspace it started with.

A ticket shows the same composer when its agent is blocked: an execution waiting for input surfaces the request on the ticket itself, with the same clickable choices as the console, so an approval can be answered where the work is tracked instead of only in the console.

Nothing about a blocked agent depends on looking at it. The app shell watches every session, counts what is waiting on the agent button, and raises a notice that opens the panel on the conversation that asked. The button also answers `⌘⇧A`, or `Ctrl+Shift+A` away from a Mac.

A conversation is one thread of work, not a series of strangers. A new run in a conversation continues the thread the
previous run left behind, for the same runtime, so the agent still knows what was said. Only a new conversation starts the
agent empty. When the thread cannot be resumed, because the runtime pruned it or you switched from Codex to Claude, the run
starts fresh with a summary of the conversation and says so in a notice rather than pretending to remember.

Working with an agent needs more than typing:

- **A change is reviewed, not read.** An approval carrying a patch renders as a diff, per file and per hunk, with line numbers and additions and removals coloured. Anything that is not a patch, such as a command, stays as it was.
- **A step can be opened.** Each tool call keeps what it was given and what it printed, so a command shows its output and a file change shows its patch without leaving for the event log.
- **Files are named, not described.** Typing `@` searches the workspace, git's own file list where there is a repository, and inserts the path the agent should read.
- **An image can be pasted.** It is written into `.vibe-kanban/attachments` inside the workspace, where a sandboxed agent can still read it, and referenced by path in the message. That directory is ignored by git.
- **What was typed survives.** An unsent message is kept per conversation, so closing the panel loses nothing.
- **Past work is one click away.** The header lists every conversation, grouped by ticket and searchable, and marks the ones whose agent is waiting.
- **The composer is one surface.** Suggestions, attachments, the box itself and its controls share a single field that grows with what you type, up to a limit, and carries one short hint rather than a paragraph of instructions.
- **The plan is a checklist.** When an agent keeps a todo list, it is one living list in the conversation rather than a tool call each time something is ticked off.
- **Thinking is separate from the answer.** Reasoning is collapsed under its own line, so it is there when you want it and out of the way when you do not.

Two settings decide how the agent works rather than what it may touch, and they travel with the run like the permission modes do:

- **Reasoning effort**, low, medium or high. Codex takes it as `model_reasoning_effort`, Claude as its effort level.
- **Web search**, off by default. It is allowed only when the run also has the network, and it maps to `tools.web_search` for Codex and to the `WebSearch` and `WebFetch` tools for Claude.

## Agent Providers And The Console Runtime

A provider is an endpoint the agents talk to. A proxy or router that fronts several vendors is an ordinary provider: a base URL, a credential from the vault, and the names of the environment variables its runtimes read. Nothing in the gateway is written against a particular service.

Those names are the point. The agent runtimes are CLIs and SDKs that take their endpoint and secret from the environment, exactly as the Claude and Codex editor extensions launch them, so each provider stores a `runtimeEnv`:

```json
{
  "baseUrlVar": "ANTHROPIC_BASE_URL",
  "authVar": "ANTHROPIC_AUTH_TOKEN",
  "extra": { "ROUTER_PROFILE": "team" }
}
```

Defaults follow the protocol, and they are the variables each vendor honours for a third-party endpoint: `anthropic-compatible` uses `ANTHROPIC_BASE_URL` with `ANTHROPIC_AUTH_TOKEN`, which is the gateway variable rather than the first-party `ANTHROPIC_API_KEY`; `openai-compatible` uses `OPENAI_BASE_URL` with `OPENAI_API_KEY`. Override either when a proxy expects names of its own.

Rules the registry enforces:

- Variable names are uppercase, and the base URL and credential variables must differ.
- Extra variables are non-secret settings only. Anything named like a key, token, or password is refused, because secrets belong in the encrypted vault and are injected from there at launch.
- A provider may set at most twelve extra variables.

Environment alone is not enough for Codex. It picks its endpoint from `model_provider` in its own `~/.codex/config.toml`, so a base URL handed to it in `OPENAI_BASE_URL` is ignored whenever that file names a provider of its own, and it then asks for the credential variable that file declares rather than the one the registry injects. A run that was routed to a configured provider therefore declares the provider on the Codex command line, on both the CLI and the app-server backend:

```
--config model_provider="team_router"
--config model_providers.team_router.base_url="https://router.internal/v1"
--config model_providers.team_router.env_key="ROUTER_API_KEY"
--config model_providers.team_router.wire_api="chat"
```

The credential variable is named only when a credential is actually attached, so Codex never waits on a variable that is never set. `wire_api` is the provider's Codex wire API field, `chat` by default and `responses` for endpoints that serve the Responses API. Anthropic-compatible providers are left alone, since Codex cannot talk to one, and a run with no model or route selected keeps whatever the host config chooses. That last case used to be silent, and it is the usual reason a healthy provider never seems to be used: a target of "Runtime default" resolves no provider at all, so neither the endpoint nor the vault credential is applied, and the agent falls back to its own configuration. A provider with no enabled model leaves that as the only possible target. The console and the ticket dispatch now say so before a run is started, the providers list marks a provider that has no model, and a run that resolved no provider records the reason in its own transcript.

At launch, the registry resolves the model, decrypts the credential inside the callback, and hands the runtime both the environment and the list of variables it declared. The runtime layer keeps its allow-list: host variables never leak in, and only the declared names, known runtime variables, and anything credential-shaped pass through. A declared value is registered as sensitive, so it is redacted from stored events even when a runtime echoes it. That is what makes the console runtime behave like the editor extensions: the CLI is spawned with the provider's endpoint and token, and nothing else.

## What The Workspace Asks A Model

The same provider that runs agents also answers questions about the work itself. Every one of these goes through the
gateway proxy, so it obeys the routing policy, the budgets and the usage accounting that everything else obeys, and
every answer becomes a card attached to what it is about. Nothing here changes a ticket, a plan or a run on its own.

- **A failed run explains itself.** The run's own events are read back and the diagnosis is written to the run as a
  notice, so the conversation says "the thread was gone, start a fresh session" instead of showing a raw stderr line.
  It happens once per run, and never for the runs the workspace started to ask a model something.
- **A plan is reviewed before it is approved.** The review sits above the execution plan with its findings and the
  steps it thinks are missing, and approving stays a person's decision.
- **A change is reviewed before local review is confirmed.** The diff comes from git, between the ticket's base and
  head commits, so it reviews what was actually committed rather than what an agent said it did.
- **A question can be answered from the repository.** The draft appears under the question with the files it relied on
  and how sure it is. Accepting it fills the answer box; it is never recorded until a person sends it.
- **A workflow is measured, then advised.** Stage timings, local-review bounces and what is blocked come from the
  events tickets already record. A model reads those numbers with the workflow document and proposes edits.
- **Tickets are found by meaning.** With an embedding model configured, the board search also matches tickets that use
  different words, and a ticket warns when similar work is already open. Without one, the search that always worked is
  what runs, and both features report themselves unavailable rather than guessing.

Routing has a matching strategy. A `learned` policy picks between its targets using what they have actually done here:
how often runs finished, then what they cost. A target with fewer than three recorded runs keeps an optimistic score,
so a newly added model still gets tried rather than being frozen out by one that happens to be first in the list.

An agent asking a question on a ticket should give its choices as data rather than prose. The `questions` action takes
`items`, each with its own `options`, which are written as nested bullets under the question and offered as buttons.
Reading options out of prose still works, but it is the fallback.

## What The Interface Costs

Three things keep a long session cheap to watch.

- **One connection.** The board, the panel, a ticket and Operations share a single socket. Each used to open its own, so a ticket with the agent open held five.
- **One render per burst.** A streamed answer arrives token by token. Events are collected and applied together roughly every 80 milliseconds, on a timer rather than an animation frame, so a background tab still receives them. Measured over 100 deltas, this took the browser from 95 render passes and 126 ms of scripting down to 2 passes and 16 ms, for identical output.
- **Only what is on screen exists.** The transcript is virtualised and each row is measured as it mounts, so a session with hundreds of turns keeps about twenty rows in the document. Rows also compare what they would show before re-rendering, and markdown is parsed once per distinct text.

## Limits

Limits live under Settings > Limits & retention, next to the providers they constrain. Operations shows the ones in force and links back there to change them. Limits are local SQLite records with `global`, `provider`, `model`, `runtime`, or `policy` scope. Budget and concurrency checks reject work before an upstream request or child process starts. Rejections create a `limit.rejected` audit record and, when a run already exists, a durable gateway event.

Costs are estimates based on configured per-million-token pricing. A missing price produces usage without cost. Runtime adapters persist usage only when the underlying CLI reports it.

## Monitoring And Troubleshooting

- Provider health comes from the latest explicit health probe.
- Active agents show their run, runtime, ticket, model, workspace reference, and last-seen time.
- Route decisions retain selected targets, candidates, exclusions, and the human-readable reason.
- Errors, logs, audit details, event payloads, and persisted context pass through centralized redaction.
- Real provider and runtime tests remain opt-in so the default suite cannot spend tokens.

If a session is interrupted after a server restart, resume it from the ticket or Agent Console. Orphaned sessions may restart without provider-side resume state. If a running dispatch stops heartbeating, its lease timeout releases capacity and requests cancellation.

## Migration And Recovery

SQLite migrations run automatically and are additive. Before upgrading, stop the server and back up the database:

```bash
cp .vibe-kanban/vibe-kanban.sqlite .vibe-kanban/vibe-kanban.sqlite.backup
```

Also back up the matching external master-key file. The database alone cannot decrypt credentials. After upgrading, run:

```bash
pnpm install
pnpm sdd:check
pnpm --filter vibe-kanban run test:gateway
pnpm sdd:build
```

On restart, unfinished runtime sessions become interrupted or orphaned and durable leases are reconciled. Retention never deletes active conversations.

## Rollback

1. Stop Vibe Kanban.
2. Restore the previous code revision.
3. Restore the database backup when the older revision cannot tolerate newly added tables or data.
4. Restore the matching master key if it was rotated.
5. Run the older revision's install, check, and build commands before starting the server.

Never copy plaintext provider credentials into logs, tickets, events, or rollback notes.
