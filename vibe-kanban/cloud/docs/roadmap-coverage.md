# Roadmap Coverage

An honest accounting of `vibe-kanban/docs/cloud-service-roadmap.md` against what is in this directory. The
roadmap is a multi-phase programme; this is its foundation and its first vertical slice, not the whole of it.

Legend: **done** — implemented and exercised by a test or the verification script. **partial** — implemented
with a named limitation. **not started** — no code.

## Phase 0 — Decisions, threat model, baselines

| Item | State |
| --- | --- |
| Organization roles | **done** — viewer, reviewer, developer, admin, owner, compared by rank |
| Which actions need local confirmation | **done** — anything above read-only, plus network or secret access |
| Provider credentials cloud- or device-managed | **partial** — device-managed only; cloud-managed deferred with KMS |
| Retention defaults | **not started** |
| Minimum supported OS versions | **not started** |
| Data residency, export, deletion | **not started** |
| Threat model document | **partial** — the trust boundary and its consequences are written up in `architecture.md`; a full threat model is not |
| RPO/RTO objectives | **not started** |
| Protocol versioning and minimum Electron version | **done** — `PROTOCOL_VERSION`, `MINIMUM_CONNECTOR_VERSION`, negotiation refuses both |

## Phase 1 — Domain, persistence, execution contracts

| Item | State |
| --- | --- |
| Framework-independent DTOs, state machines, envelopes, error taxonomy | **done** |
| Repository interfaces off `node:sqlite` | **done for the cloud** — `pg` repositories; the local app is unchanged |
| `ExecutionTarget` separating orchestration from process supervision | **done** — orchestration in the cloud, supervision in `ExecutionTargetService` |
| Workspaces as stable IDs, not paths | **done** — and enforced by validators on both sides |
| Actor, organization, project, device, workspace, correlation context | **done** — on commands, events, and audit records |
| Versioned command and event envelopes | **done** |
| Command ID, idempotency key, expiry, permission, actor, target, signature | **done** |
| Event run ID, command ID, monotonic sequence, timestamp, type, redacted payload, version | **done** |
| Ack, retry, cancel, timeout, resume, rejection, terminal behaviour | **done** |
| Capability negotiation | **done** |
| Contract tests both implementations must pass | **done** — 55 tests over shared fixtures |
| Configurable API and realtime client | **done** — `VITE_CLOUD_API_URL` |
| Centralized auth, retries, errors, reconnect | **done** — `ApiClient`, single-flight refresh |
| Realtime partitioned by org, project, device, run | **done** — room helpers in the contracts package |

## Phase 2 — Multi-tenant control plane

| Item | State |
| --- | --- |
| OIDC/OAuth login | **not started** — password sign-in with rotating refresh tokens instead |
| Short-lived access tokens, secure refresh | **done** |
| Organizations, memberships, projects, roles, permission checks | **done** |
| `organization_id` / `project_id` on every entity | **done** |
| Object-level authorization on REST, realtime, worker paths | **done** — guard on REST, membership check on every room join |
| Automated cross-tenant isolation tests | **partial** — covered by the verification script, not yet by unit tests per resource |
| Row-level security as defence in depth | **not started** |
| PostgreSQL repositories and migrations | **done** |
| Transaction-safe per-stream sequencing | **done** |
| Idempotency constraints | **done** |
| Transactional outbox | **done** |
| Append-only records separated from mutable projections | **done** — `run_events` vs `run_questions` |
| Indexes and partitioning strategy | **partial** — indexes yes, partitioning not yet |
| Optimistic concurrency on edits | **partial** — state transitions are compare-and-set; ticket/workflow editing does not exist here |

## Phase 3 — Electron connector MVP

| Item | State |
| --- | --- |
| Main/preload/renderer boundary | **done** |
| Context isolation, sandbox, no node integration | **done** |
| Typed IPC allowlist | **done** — `IPC_CHANNELS` is the allowlist, shared by both sides |
| CSP, blocked navigation and window opens | **done** |
| Signed builds and auto-update | **not started** |
| PKCE or device authorization grant | **partial** — sign-in with credentials, once, at enrollment |
| Per-device keypair | **done** |
| Private key in the OS credential store | **done** — `safeStorage`, with a 0600 fallback that says it is weaker |
| Device listing, last-seen, logout, rotation, revocation | **done** |
| Refuse commands when trust is gone | **done** |
| Workspace selection and boundary validation | **done** |
| Workspace IDs mapped to paths only in Electron | **done** |
| Safe metadata without the path | **done** — remote fingerprint is a digest, never the URL |
| Detect moved, deleted, inaccessible workspaces | **done** — each reported distinctly |
| Confirm before remapping | **done** |
| Authenticated outbound WSS with heartbeat and backoff | **done** |
| Validate signature, expiry, device, workspace, permission, protocol, idempotency | **done** |
| Start, input, cancel, terminal status, resume | **done** for start, input, cancel, terminal; resume is dispatchable but untested |
| Local confirmation for elevated permission | **done** |
| Reject escaping paths and mismatched workspaces | **done** — 11 path-safety tests |
| Persist command before acknowledging | **done** |
| Persist events before sending | **done** |
| Ack by sequence, retain unacknowledged across restart | **done** |
| Deduplicate across reconnect and restart | **done** |
| Reconcile after reconnect | **done** |
| Bounded cache preserving audit-critical events | **done** |

## Phase 4 — Distributed orchestration

| Item | State |
| --- | --- |
| Durable workers with PostgreSQL leases | **partial** — leases are durable and replica-safe; scheduling happens in the API process, not a separate worker |
| Schedule only to an online, authorized, capable device | **done** |
| Lease claim, heartbeat, expiry, retry safe across workers | **done** |
| Concurrency limits per org/project/provider/model/device/user | **not started** |
| Budget and policy checks | **not started** |
| Parent/specialist execution graphs | **not started** |
| Bind execution to the approved plan revision | **done** |
| Invalidate approval when the plan or scope changes | **done** |
| Local consent for escalation | **done** |
| Durable approval delivery across reconnect | **done** — via the outbox |
| Cancellation authoritative across cloud, browser, device, process | **done** |
| Room-scoped delivery | **done** |
| Distributed pub/sub across replicas | **partial** — device delivery yes, browser fan-out needs the Redis adapter |
| Authenticate every socket handshake | **done** |
| Catch-up from durable sequence before live events | **done** |
| Backpressure and coalescing | **not started** |

## Phases 5 to 7

Not started: KMS envelope encryption, object storage, retention and deletion, backup and restore drills,
OpenTelemetry, rate limits and admission control, beta programme, penetration testing, release signing.

One Phase 5 item is partly met early: redaction runs at the protocol boundary on both sides, with tests that
assert secrets do not survive into stored payloads.

## Verification available today

```bash
pnpm --filter @vibe-kanban-cloud/contracts test   # 55 contract tests
pnpm --filter cloud-api exec jest                 # 15 unit tests
pnpm --filter electron-connector test             # 11 path-safety tests
pnpm verify                                       # end-to-end, needs Postgres and a running API
```

`pnpm verify` asserts, against a real database and a real socket: tenant isolation, unauthenticated refusal,
device enrollment, challenge-response handshake, dispatch to an online device, signature verification on the
device, run idempotency, contiguous event sequencing, duplicate-event deduplication, completion, refusal of a
write run with no approval, refusal with an undecided approval, acceptance with an approved one, and refusal
of a revoked device's reconnection.
