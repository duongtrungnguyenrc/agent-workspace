# Migration Anchor

The local application at `vibe-kanban/` is the anchor this project was built against. Nothing in it was
changed. This document records where each of its concepts went, so the migration is a mapping exercise rather
than a rediscovery.

## Concept mapping

| Local (`vibe-kanban/`) | Cloud project | Note |
| --- | --- | --- |
| `server/gateway/contracts.ts` | `packages/contracts/src/**` | Split into protocol, runtime, and security. Framework-free so all three planes share it. |
| `GatewayEvent` union | `DeviceEvent` / `RunEvent` | Same event kinds, so the existing console renders a cloud run. Gains an envelope: `eventId`, `localSequence`, cloud-assigned `sequence`. |
| `WorkspacePermission` | `PermissionScope` + `CommandTarget.workspaceId` | The `root` field is gone. This is the single most important difference. |
| `AgentSessionState` | `RunState` | Same states plus `scheduling`, `dispatched`, `waiting_for_approval`. |
| `ExecutionLeaseState` | unchanged | Transitions copied verbatim. |
| `GatewayErrorCode` | `ProtocolErrorCode` | Original codes kept; distributed ones added below them. |
| `server/gateway/security.ts` redaction | `packages/contracts/src/security/redaction.ts` | Applied at the protocol boundary on both sides rather than per call site. |
| `server/security/vault.ts` | `apps/electron-connector/src/main/services/secure-store.service.ts` | Device-local secrets move to the OS credential store via `safeStorage`. Cloud-managed credentials are not implemented. |
| `server/gateway/persistence/repository.ts` | `apps/cloud-api/src/**/repositories/*.ts` | SQLite `db.prepare(...)` becomes `pg` with parameterized SQL and row mappers. No ORM, matching the reference backend. |
| `MAX(sequence) + 1` | `run_event_streams.next_sequence` | Row-locked allocator; the roadmap calls this out by name. |
| `server/gateway/dispatch/service.ts` | `runs/services/run-orchestration.service.ts` + `command-dispatch.service.ts` | Orchestration split from child-process supervision, which now lives on the device. |
| `server/gateway/runtimes/*` | `electron-connector/src/main/services/execution-target.service.ts` | The `ExecutionTarget` boundary the roadmap asks for. |
| Socket.IO `io.emit(...)` | `outbox_messages` + `OutboxDispatchService` | Transactional outbox rather than emit-from-service. |
| `server/security/auth.ts` sessions | `identity/` module | Password verifier plus hashed, rotating refresh tokens. |
| `server/security/audit.ts` | `audit/` module | Gains organization, project, device, and outcome columns. |

## What the local application keeps

Local-only mode is untouched and remains the default way to run Vibe Kanban. This project does not import from
it, does not modify it, and is not referenced by it:

- The root `pnpm-workspace.yaml` lists `vibe-kanban` exactly, so `vibe-kanban/cloud` is a separate workspace
  that a root `pnpm install` does not descend into.
- `vibe-kanban/tsconfig.json` includes only `ui/src` and `server`.
- `vibe-kanban/vite.config.mjs` is rooted at `ui`.

## Suggested migration order

The roadmap's delivery slices, annotated with what already exists here:

1. Extract versioned contracts — **done** (`packages/contracts`, 55 contract tests).
2. Repository interfaces preserving SQLite — **not needed for the cloud**; the local app keeps its SQLite
   repositories, and the cloud has its own `pg` ones. Doing this in the local app remains worthwhile for the
   local `ExecutionTarget` split.
3. Organizations, projects, memberships, authorization — **done**.
4. PostgreSQL persistence and migration tooling — **done** (three migrations, advisory-locked runner).
5. Electron security shell and device enrollment — **done**.
6. Workspace registration and local path mapping — **done**.
7. Outbound device connection with durable inbox/outbox — **done**.
8. One read-only agent run end to end — **done** (`echo` runtime; Codex and Claude Code command lines are
   written but unexercised).
9. Questions, approval, input, cancellation, reconnect — **done**.
10. Write-enabled execution with local confirmation and plan revision binding — **done**.
11. Distribute leases and realtime delivery across replicas — **partial**; leases and device delivery are
    replica-safe, browser fan-out needs the Socket.IO Redis adapter.
12. KMS-backed secrets, object storage, retention, backup, restore — **not started**.
13. Production observability, limits, security testing, release signing — **not started**.

## Moving existing local data

Not implemented, and deliberately so: the roadmap says never to silently upload a local workspace database.
When it is built, the shape should be an explicit export/import that the user runs per project, writing
`external_id` and migration provenance onto the cloud rows so the local database remains the source of truth
until the cloud copy is verified.
