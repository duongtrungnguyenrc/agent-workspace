# Cloud Control Plane Architecture

## What runs where

```text
Browser console (apps/web)
    |  REST + Socket.IO (/console)
    v
Cloud API (apps/cloud-api) ──── PostgreSQL
    |     ^                      (tenancy, runs, append-only events, outbox, audit)
    |     └── outbox drain
    |  Socket.IO (/devices), outbound-initiated
    v
Electron connector (apps/electron-connector)
    |---- workspace map (workspace id -> absolute path, device-local)
    |---- Git and the local filesystem
    |---- Codex / Claude Code / echo runtime
    `---- encrypted SQLite inbox + outbox
```

Both planes compile against `packages/contracts`, which holds the envelopes, state machines, permission
vocabulary, redaction, and validators. Neither plane owns the protocol; the package does.

## The one rule everything else follows

A workspace crosses the wire as a `workspaceId`. The mapping from that identifier to `/Users/someone/code/thing`
exists only inside the connector, in one file on one machine. Every other property falls out of it:

- The cloud can schedule work without knowing anything about the device's disk.
- A leaked cloud database reveals no local paths, because there are none to reveal.
- A command that names a path is malformed by construction — the validator rejects absolute and escaping paths
  on both sides, and the connector re-attaches the root itself.

## Why delivery goes through an outbox

A service that emits to a socket inside its own transaction has two failure modes it cannot reconcile: it can
commit and fail to notify, or notify and fail to commit. So no service here touches a socket. They write to
`outbox_messages` in the same transaction as the change, and `OutboxDispatchService` drains that table onto
sockets afterwards.

This is also what keeps the module graph acyclic. `realtime` imports `runs`; `runs` imports nothing from
`realtime`. There is no `forwardRef` anywhere in the application.

Device messages are claimed only by the replica that holds that device's socket, so a multi-replica deployment
needs no coordination for them. Room messages go out through the local Socket.IO server, so more than one
replica needs the Socket.IO Redis adapter for browsers to see events committed elsewhere.

## Ordering and idempotency

| Concern | Mechanism |
| --- | --- |
| Two schedulers, one run | Partial unique index on live `execution_leases` rows |
| Two appenders, one sequence | `run_event_streams.next_sequence` incremented under a row lock, `RETURNING` the allocated value |
| The same intent issued twice | `UNIQUE (run_id, idempotency_key)` on commands, `UNIQUE (project_id, idempotency_key)` on runs |
| A redelivered command | The stored envelope is resent byte-for-byte; the device recognizes the id and does nothing |
| A resent event | `UNIQUE (run_id, event_id)`; the append returns the sequence it already has |
| A command that outlived its window | `expiresAt` in the signed envelope, checked on both sides, plus a sweep |

`MAX(sequence) + 1` appears nowhere. The allocator row is the only contention point, and it is per run.

## Authority

Three independent gates stand between a request and a write to somebody's disk:

1. **Role.** The route names an organization; `OrganizationAccessGuard` resolves membership and compares role
   ranks. A non-member gets the same answer as someone asking about a tenant that does not exist.
2. **Approval.** A run above read-only must name an approval that is decided, still matches its plan digest,
   belongs to the same project, and grants at least the requested scope. All four are checked separately,
   because each has its own honest error.
3. **Local consent.** The connector asks the person at the keyboard before anything that could widen what
   happens on that machine. A cloud approval authorizes the work; it does not authorize the machine.

Commands are signed with ed25519 and verified by the device against the key it received at enrollment. The
device proves itself with a challenge signature, not only with its token, so a stolen token alone is not a
device and a copied key alone does not survive revocation.

## What is deliberately not here

- No Redis adapter, so browser fan-out is single-replica for now.
- No KMS envelope encryption; cloud-managed provider credentials are not implemented at all yet, which is
  safer than implementing them badly.
- No object storage or artifact upload path.
- No OIDC. Sign-in is email and password with rotating refresh tokens; the identity module is shaped so an
  external provider slots in beside it.
- No packaging, code signing, or auto-update for the Electron app.

`roadmap-coverage.md` maps each of these to the roadmap item it belongs to.
