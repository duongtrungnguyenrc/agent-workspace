# Gateway Operations And Upgrades

## Setup

1. Run `pnpm install` and `pnpm vk:build` from the workspace root.
2. Start the local server with `pnpm vk:serve`.
3. Configure credentials, providers, models, aliases, and policies in Settings.
4. Open `/operations` to inspect usage, cost, health, routes, errors, limits, active sessions, and retention.

Loopback mode is the default. LAN mode requires authentication and an allowed origin. TLS termination remains the operator's responsibility.

## Compatibility

- `GET /v1/models` lists enabled models, aliases, and policies.
- `POST /v1/chat/completions` supports buffered and SSE OpenAI-compatible responses.
- `/agent` runs Codex or Claude Code with explicit workspace, network, and approval modes.
- Approved task tickets can dispatch primary, read-only specialist, and aggregation runs.

## Limits

Limits are local SQLite records with `global`, `provider`, `model`, `runtime`, or `policy` scope. Budget and concurrency checks reject work before an upstream request or child process starts. Rejections create a `limit.rejected` audit record and, when a run already exists, a durable gateway event.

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
pnpm vk:check
pnpm --filter vibe-kanban run test:gateway
pnpm vk:build
```

On restart, unfinished runtime sessions become interrupted or orphaned and durable leases are reconciled. Retention never deletes active conversations.

## Rollback

1. Stop Vibe Kanban.
2. Restore the previous code revision.
3. Restore the database backup when the older revision cannot tolerate newly added tables or data.
4. Restore the matching master key if it was rotated.
5. Run the older revision's install, check, and build commands before starting the server.

Never copy plaintext provider credentials into logs, tickets, events, or rollback notes.
