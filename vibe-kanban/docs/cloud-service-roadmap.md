# Vibe Kanban Cloud Service Roadmap

## Purpose

Transform Vibe Kanban from a local-first developer tool into an online control
plane that lets people plan, approve, execute, review, and audit work against a
local workspace through a trusted Electron application.

The cloud coordinates work. The Electron application owns local execution.
Source code, Git credentials, local agent sessions, and absolute workspace paths
stay on the user's device by default.

This document is a product and architecture roadmap, not the live execution
tracker. Before implementation, convert each approved delivery slice into a
Vibe Kanban task with a current specification, an approval-gated execution plan,
progress evidence, verification results, commits, and pull-request trace.

## Target Outcome

- [ ] A user can sign in to Vibe Kanban from the web and manage organizations,
      projects, tickets, workflows, approvals, agent conversations, and reviews.
- [ ] A user can register one or more local workspaces through an Electron app
      without exposing an inbound port on their machine.
- [ ] The cloud can request controlled work from an online local workspace over
      an authenticated outbound connection.
- [ ] The Electron app can run Codex or Claude against the selected workspace,
      stream progress, request approval, accept input, and support cancellation.
- [ ] Local work continues safely through temporary network loss and reconciles
      with the cloud without duplicate commands or missing events.
- [ ] Every material action is attributable to an organization, project, user,
      device, workspace, ticket, run, and approval decision.
- [ ] Tenant data, credentials, source code, local paths, events, attachments,
      backups, and logs have explicit security and retention policies.

## Product Principles

- [ ] Keep source local by default; upload only explicitly selected snippets,
      diffs, attachments, or artifacts required by an approved workflow.
- [ ] Use the cloud as the system of record for coordination, approval, audit,
      collaboration, policy, and durable run history.
- [ ] Use Electron as the trusted local execution plane for filesystem, Git,
      local tools, and coding-agent runtimes.
- [ ] Require explicit approval before a run gains write access, unrestricted
      network access, secret access, or destructive capability.
- [ ] Fail closed when identity, authorization, device trust, command integrity,
      workspace scope, or data ownership cannot be established.
- [ ] Make commands and events idempotent so retry and reconnect are safe.
- [ ] Preserve the existing local-only mode throughout the migration.
- [ ] Start as a modular monolith and split services only when scale, reliability,
      or ownership data demonstrates the need.

## Trust And Data Boundaries

### Cloud-owned data

- [ ] Store organizations, memberships, projects, tickets, workflows, approval
      state, comments, questions, conversations, run metadata, ordered events,
      usage, limits, audit records, and device registrations in the cloud.
- [ ] Store only a stable workspace identifier and safe display metadata in the
      cloud; do not store the local absolute path.
- [ ] Store approved uploaded artifacts in encrypted object storage with tenant,
      project, retention, and access metadata.
- [ ] Encrypt cloud-managed provider credentials with envelope encryption and a
      managed KMS; never return plaintext through read APIs.
- [ ] Apply tenant scope to every persistent record and authorization decision.

### Device-owned data

- [ ] Keep repository files, Git working tree, local Git credentials, local agent
      login state, workspace path mapping, and device private keys on the device.
- [ ] Keep device-local secrets in the operating system credential store.
- [ ] Keep an encrypted local SQLite cache for the command inbox, event outbox,
      acknowledgements, and recovery metadata.
- [ ] Prevent the Electron renderer from directly accessing Node.js, the
      filesystem, credentials, or child processes.

### Explicit transfer rules

- [ ] Classify every cloud-device payload as command, event, prompt context,
      artifact, secret reference, or audit metadata.
- [ ] Define maximum size, retention, redaction, encryption, and allowed readers
      for every payload class.
- [ ] Require an explicit user or policy decision before uploading repository
      content beyond bounded metadata.
- [ ] Use pre-signed object-storage uploads for large artifacts instead of JSON
      request bodies or WebSocket messages.
- [ ] Record who requested each transfer, why it was required, and when it expires.

## Target Architecture

```text
Cloud Web UI
    |
Cloud API / BFF ---- PostgreSQL
    |                Object Storage
    |                KMS / Secret Manager
    |
Realtime Gateway ---- Queue / PubSub ---- Orchestrator Workers
    |
    | outbound authenticated WSS
    |
Electron Local Connector
    |---- Local workspace and filesystem
    |---- Git
    |---- Codex / Claude runtime
    `---- Encrypted SQLite inbox/outbox
```

Initial deployment units may share one repository and domain package:

- [ ] `cloud-api`: identity, tenancy, projects, tickets, workflows, approvals,
      provider settings, artifacts, and public APIs.
- [ ] `orchestrator-worker`: scheduling, leases, limits, retries, cancellation,
      command dispatch, and reconciliation.
- [ ] `realtime-gateway`: browser subscriptions and authenticated device sessions.
- [ ] `electron-connector`: device enrollment, workspace mapping, policy prompts,
      local execution, event streaming, and recovery.
- [ ] Shared packages: contracts, state machines, validation, authorization,
      redaction, protocol compatibility, and telemetry attributes.

## Phase 0 - Decisions, Threat Model, And Baselines

### Product decisions

- [ ] Define the initial customer model: individual accounts, teams, or both.
- [ ] Define organization roles: owner, admin, developer, reviewer, and viewer.
- [ ] Define which actions require a local confirmation in addition to a cloud
      approval.
- [ ] Define whether provider credentials may be cloud-managed, device-managed,
      or both.
- [ ] Define default retention for conversations, events, artifacts, audit logs,
      deleted projects, and revoked devices.
- [ ] Define the minimum supported Windows, macOS, and Linux versions.
- [ ] Define data residency, export, deletion, and recovery requirements for the
      initial release.

### Security and reliability baseline

- [ ] Produce a threat model covering tenant escape, IDOR, stolen sessions,
      stolen devices, malicious commands, renderer compromise, path traversal,
      prompt-driven exfiltration, secret leakage, replay, and supply-chain risk.
- [ ] Classify data and document its authoritative owner and storage location.
- [ ] Establish recovery point and recovery time objectives for cloud data.
- [ ] Establish availability and event-delivery objectives for interactive runs.
- [ ] Capture current local-mode behavior and run the existing typecheck and test
      suite as the compatibility baseline.
- [ ] Define protocol versioning and the minimum Electron version accepted by the
      cloud.

### Exit criteria

- [ ] Product, security, tenancy, retention, and recovery decisions are approved.
- [ ] The trust-boundary diagram and threat model have named owners.
- [ ] Cloud and local responsibilities are unambiguous for every data class.
- [ ] No Phase 1 implementation question can materially change product intent or
      the trust boundary.

## Phase 1 - Separate Domain, Persistence, And Execution Contracts

### Domain extraction

- [ ] Move shared gateway DTOs, state machines, identifiers, validation, event
      envelopes, and error taxonomy into framework-independent packages.
- [ ] Introduce repository interfaces so domain services no longer depend directly
      on `node:sqlite` or SQLite-specific SQL.
- [ ] Introduce an `ExecutionTarget` interface that separates orchestration from
      child-process supervision.
- [ ] Represent local workspaces by stable IDs in cloud-facing contracts rather
      than filesystem paths.
- [ ] Add explicit actor, organization, project, device, workspace, and correlation
      context to commands, events, audit records, and logs.
- [ ] Preserve a SQLite implementation for local-only mode.

### Protocol definition

- [ ] Define versioned command and event envelopes.
- [ ] Give every command a unique command ID, idempotency key, expiry, requested
      permission, initiating actor, target device, target workspace, and signature.
- [ ] Give every event a run ID, command ID, monotonically increasing sequence,
      timestamp, type, redacted payload, and protocol version.
- [ ] Define acknowledgement, retry, cancellation, timeout, resume, rejection, and
      terminal-state behavior.
- [ ] Define capability negotiation between cloud and Electron versions.
- [ ] Add contract tests and fixtures that both cloud and Electron implementations
      must pass.

### Web client preparation

- [ ] Replace same-origin assumptions with a configurable API and realtime client.
- [ ] Centralize authentication, request IDs, retries, errors, and reconnect logic.
- [ ] Partition realtime subscriptions by organization, project, device, and run.
- [ ] Preserve the current local server as a supported backend during migration.

### Exit criteria

- [ ] Existing local workflows pass unchanged through the new interfaces.
- [ ] Cloud-facing contracts contain no local absolute path.
- [ ] Command replay and event replay are deterministic in contract tests.
- [ ] The web UI can target either local mode or a test cloud endpoint by
      configuration.

## Phase 2 - Multi-tenant Cloud Control Plane

### Identity and tenancy

- [ ] Integrate OIDC/OAuth login with short-lived access tokens and secure refresh
      handling.
- [ ] Add organizations, memberships, invitations, projects, roles, and explicit
      permission checks.
- [ ] Add `organization_id` and `project_id` ownership to every cloud entity.
- [ ] Enforce object-level authorization on every REST, realtime, artifact, and
      worker access path.
- [ ] Add automated cross-tenant isolation tests for every resource type.
- [ ] Consider PostgreSQL row-level security as defense in depth after application
      authorization is in place.

### PostgreSQL persistence

- [ ] Implement PostgreSQL repositories and schema migrations.
- [ ] Replace `MAX(sequence) + 1` allocation with transaction-safe per-stream
      sequencing.
- [ ] Preserve idempotency constraints for commands, runs, leases, and messages.
- [ ] Implement transactional outbox/inbox behavior for database-to-queue changes.
- [ ] Separate append-only audit/event records from mutable projections where it
      improves recovery and query performance.
- [ ] Add indexes and partitioning strategy based on tenant, project, run, time,
      and retention access patterns.

### Cloud API and collaboration

- [ ] Expose organization/project-scoped tickets, workflows, approvals, comments,
      questions, conversations, and run history.
- [ ] Preserve task-plan approval and local-review gates.
- [ ] Route realtime messages only to authorized rooms and users.
- [ ] Add optimistic concurrency or version checks to prevent silent overwrites.
- [ ] Add user-visible conflict handling for simultaneous ticket and workflow edits.

### Exit criteria

- [ ] Two test organizations cannot read, infer, subscribe to, or mutate each
      other's data.
- [ ] Every mutation has an authenticated actor and an audit event.
- [ ] Database restore tests recover tenant relationships, ordered events, and
      approval history correctly.
- [ ] Multiple API replicas can serve the same tenant without sticky sessions.

## Phase 3 - Electron Local Connector MVP

### Secure application shell

- [ ] Create the Electron main process, preload bridge, and renderer boundary.
- [ ] Enable context isolation and sandboxing; disable renderer Node integration.
- [ ] Define a minimal, typed IPC allowlist with schema validation on both sides.
- [ ] Add Content Security Policy and block arbitrary navigation and window opens.
- [ ] Add signed application builds and prepare signed auto-update channels.
- [ ] Keep credential, filesystem, process, and network authority in the main
      process or a supervised local daemon.

### Device enrollment

- [ ] Sign in with Authorization Code + PKCE or Device Authorization Grant.
- [ ] Generate a per-device asymmetric keypair.
- [ ] Store the private key and refresh material in the operating system credential
      store.
- [ ] Register device name, public key, platform, application version, and declared
      capabilities with the cloud.
- [ ] Support device listing, last-seen state, logout, key rotation, and immediate
      revocation.
- [ ] Refuse commands when the device, session, protocol, or app version is no
      longer trusted.

### Workspace registration

- [ ] Let the user select a local directory and validate that it remains inside the
      chosen workspace boundary.
- [ ] Map cloud workspace IDs to local absolute paths only inside Electron storage.
- [ ] Record safe metadata such as display name, repository remote fingerprint,
      active branch, and capabilities without uploading the path.
- [ ] Detect moved, deleted, inaccessible, or permission-changed workspaces.
- [ ] Require user confirmation before remapping a cloud workspace ID to another
      local directory.

### Local execution

- [ ] Establish one authenticated outbound WSS connection with heartbeat and
      exponential reconnect.
- [ ] Validate command signature, expiry, device, workspace, permission, protocol,
      and idempotency before execution.
- [ ] Implement agent start, input, cancellation, terminal status, and resume for
      one supported runtime first.
- [ ] Reuse the existing runtime normalization, redaction, approval, and event
      contracts where possible.
- [ ] Present local confirmation for elevated permission or policy-sensitive work.
- [ ] Reject unresolved paths, escaping paths, unsupported capabilities, expired
      approvals, and commands targeting an offline or mismatched workspace.

### Offline and reconnect safety

- [ ] Persist command receipt before acknowledging it to the cloud.
- [ ] Persist outbound events before sending them.
- [ ] Acknowledge events by stream sequence and retain unacknowledged events across
      restart.
- [ ] Deduplicate commands across reconnect and process restart.
- [ ] Reconcile cloud run state, local process state, command state, and event
      acknowledgement after reconnect.
- [ ] Bound local cache size and preserve terminal and audit-critical events during
      cleanup.

### Exit criteria

- [ ] A cloud user can register a device and workspace, start a read-only run,
      stream output, answer a question, cancel it, and reconnect without data loss.
- [ ] Duplicate delivery never starts the same command twice.
- [ ] Revoking a device prevents new commands and terminates or quarantines active
      work according to policy.
- [ ] Compromising the renderer alone does not expose local credentials or provide
      direct filesystem/process access.

## Phase 4 - Distributed Orchestration And Controlled Workflows

### Scheduling and leases

- [ ] Move execution scheduling to durable workers using PostgreSQL leases or a
      managed queue.
- [ ] Schedule only to an online, authorized device with the required workspace and
      declared capabilities.
- [ ] Make lease claim, heartbeat, expiry, retry, and terminal transitions safe
      across multiple workers.
- [ ] Apply per-organization, project, provider, model, runtime, device, and user
      concurrency limits.
- [ ] Apply budget and policy checks before any provider request or local side
      effect begins.
- [ ] Preserve parent/specialist/aggregation execution graphs and retry lineage.

### Approval enforcement

- [ ] Bind every execution to the exact approved plan revision.
- [ ] Invalidate approval when the plan, target workspace, permissions, relevant
      policy, or execution scope changes.
- [ ] Require local consent for permission escalation even when a cloud plan was
      approved.
- [ ] Deliver approval requests and answers durably when web or Electron reconnects.
- [ ] Make cancellation authoritative and visible across cloud, browser, Electron,
      and the local child process.

### Realtime scale

- [ ] Replace process-local broadcasts with room-scoped delivery.
- [ ] Add distributed pub/sub so all API and realtime replicas observe committed
      events.
- [ ] Authenticate every browser and device socket handshake and periodically
      revalidate long-lived sessions.
- [ ] Support catch-up from durable event sequence before accepting live events.
- [ ] Add backpressure and coalescing for high-frequency output without changing
      authoritative ordering.

### Exit criteria

- [ ] Restarting any cloud replica does not lose, duplicate, or orphan accepted
      work.
- [ ] Multiple workers cannot execute the same lease concurrently.
- [ ] Approval and permission changes take effect before the next side effect.
- [ ] Offline devices are handled as unavailable targets, not as failed workspaces.

## Phase 5 - Data Protection, Privacy, And Recovery

### Encryption and secrets

- [ ] Use TLS for all browser, service, queue, object-storage, and device traffic.
- [ ] Encrypt databases, backups, object storage, and local Electron cache at rest.
- [ ] Use KMS envelope encryption for cloud-managed provider credentials.
- [ ] Rotate data-encryption keys, signing keys, device keys, and session keys
      without losing access to valid data.
- [ ] Keep device-local account credentials out of cloud payloads, logs, events,
      support bundles, crash reports, and analytics.
- [ ] Add automated secret scanning and redaction tests for structured and
      unstructured payloads.

### Data lifecycle

- [ ] Define retention by data class and allow stricter organization policies.
- [ ] Implement archive, export, project deletion, organization deletion, and
      account deletion with documented grace periods.
- [ ] Implement cryptographic or physical deletion for expired artifacts and
      credentials where required.
- [ ] Keep immutable security audit records for the required period while removing
      unnecessary prompt or source content.
- [ ] Let administrators see where data is stored and which devices hold local
      workspace mappings.

### Backup and disaster recovery

- [ ] Enable encrypted PostgreSQL backups and point-in-time recovery.
- [ ] Enable versioning and lifecycle rules for object storage.
- [ ] Back up configuration and encrypted secret material without exporting KMS
      plaintext keys.
- [ ] Test full restore into an isolated environment on a fixed schedule.
- [ ] Verify restored event ordering, tenant ownership, approvals, device
      revocations, artifact access, and audit continuity.
- [ ] Document regional outage, queue loss, database corruption, compromised key,
      and accidental deletion runbooks.

### Exit criteria

- [ ] Recovery drills meet the approved RPO and RTO.
- [ ] Export and deletion tests cover database rows, indexes, object storage,
      caches, search data, and backups according to policy.
- [ ] A leaked application database is insufficient to decrypt managed provider
      credentials.
- [ ] Logs, traces, events, and support bundles pass automated secret-leak tests.

## Phase 6 - Operations, Observability, And Cost Control

### Observability

- [ ] Add OpenTelemetry traces across browser request, cloud API, worker, realtime
      gateway, Electron command, local runtime, and event acknowledgement.
- [ ] Use structured logs with tenant-safe identifiers and centralized redaction.
- [ ] Track device connectivity, command latency, queue latency, event lag, retry
      rate, duplicate rate, run completion, approval wait, provider usage, and cost.
- [ ] Separate operational metadata from prompt/source content in telemetry.
- [ ] Add tenant-safe dashboards and on-call alerts for user-impacting failures.

### Service protection

- [ ] Add per-IP, user, organization, device, and endpoint rate limits.
- [ ] Add request-size, event-size, artifact-size, and transcript-size limits.
- [ ] Add admission control and load shedding before queues become unrecoverable.
- [ ] Add abuse detection for credential testing, device enrollment, event flood,
      artifact upload, and runaway agent execution.
- [ ] Add quotas, metering, budget alerts, and hard limits with durable rejection
      evidence.

### Exit criteria

- [ ] Operators can trace a failed run end to end without reading sensitive source
      content.
- [ ] A single tenant, device, provider, or large transcript cannot exhaust the
      whole service.
- [ ] Usage and cost attribution agree with durable run records.
- [ ] Alerts are exercised through game days rather than only configured.

## Phase 7 - Beta, Hardening, And General Availability

### Private beta

- [ ] Start with individual accounts using one organization and one device.
- [ ] Validate installation, enrollment, workspace registration, read-only runs,
      approval, write runs, reconnect, upgrade, revocation, and support flows.
- [ ] Collect performance, reliability, usability, and data-transfer measurements.
- [ ] Resolve the highest-risk findings before enabling team collaboration.

### Team beta

- [ ] Enable invitations, roles, reviewers, shared projects, and multiple devices.
- [ ] Test simultaneous users, conflicting edits, reviewer handoff, offline devices,
      and revoked membership during active work.
- [ ] Conduct penetration testing focused on tenant isolation, device trust, remote
      execution, Electron IPC, path safety, artifacts, and secret handling.
- [ ] Complete privacy, retention, incident-response, and support procedures.

### General availability

- [ ] Publish supported platforms, data handling, status, backup, recovery,
      retention, and security documentation.
- [ ] Require signed Electron releases and enforce a minimum safe version.
- [ ] Complete capacity testing for expected concurrent sockets, devices, runs,
      event throughput, database growth, and artifact storage.
- [ ] Complete rollback drills for cloud migrations and Electron releases.
- [ ] Establish a vulnerability intake, patch SLA, dependency update process, and
      customer incident communication process.

### Exit criteria

- [ ] Security review has no unresolved critical or high-risk findings.
- [ ] Tenant isolation, backup restore, device revocation, offline recovery, and
      upgrade rollback have current evidence.
- [ ] Production SLOs, alerts, runbooks, ownership, and support escalation are live.
- [ ] GA scope and known limitations are documented and accepted.

## Cross-cutting Verification Matrix

### Functional

- [ ] Create and manage organizations, projects, memberships, tickets, workflows,
      approvals, conversations, and reviews.
- [ ] Enroll, rename, revoke, reconnect, and upgrade devices.
- [ ] Register, remap, disconnect, and remove workspaces safely.
- [ ] Start, stream, question, approve, cancel, retry, resume, and finish runs.
- [ ] Preserve local-only mode and migrate existing local data deliberately.

### Security

- [ ] Test horizontal and vertical authorization on every resource.
- [ ] Test replayed, expired, modified, cross-device, and cross-workspace commands.
- [ ] Test symlinks, path traversal, filesystem race conditions, and unsafe Git
      configuration.
- [ ] Test malicious renderer content and compromised web content against Electron
      IPC boundaries.
- [ ] Test secrets in prompts, runtime output, errors, provider responses, logs,
      traces, attachments, exports, and support bundles.

### Reliability

- [ ] Test browser, API, worker, queue, database, realtime, Electron, and agent
      runtime restarts at every command lifecycle state.
- [ ] Test offline periods longer than token, lease, command, and retention windows.
- [ ] Test duplicate, delayed, reordered, and missing messages.
- [ ] Test device clock skew and stale application versions.
- [ ] Test partial artifact uploads and exhausted local disk.

### Performance

- [ ] Load test concurrent browser sockets and device sockets independently.
- [ ] Load test long-running agents with high-frequency streamed output.
- [ ] Measure event catch-up, database contention, queue age, artifact throughput,
      and UI rendering for large histories.
- [ ] Validate rate limits and backpressure under overload.
- [ ] Define capacity thresholds that trigger scaling or architectural separation.

## Migration Strategy

- [ ] Keep the current local SQLite application functional while contracts and
      repositories are extracted.
- [ ] Add a cloud backend behind the same public domain interfaces.
- [ ] Introduce Electron initially as a remote execution target, not as a rewrite
      of the existing UI and runtime logic.
- [ ] Provide an explicit export/import or enrollment flow for local tickets and
      workflows; never silently upload an existing local workspace database.
- [ ] Let users choose which projects become cloud projects and which remain local.
- [ ] Mark cloud-synced records with stable external IDs and migration provenance.
- [ ] Verify counts, ownership, relationships, approval revisions, event order, and
      hashes before declaring a migration complete.
- [ ] Keep a rollback path until the cloud project is verified and accepted.

## Initial Delivery Slices

Create approval-gated Vibe Kanban tasks in this order:

- [ ] Extract versioned cloud-device contracts and shared state machines.
- [ ] Add repository interfaces while preserving the SQLite implementation.
- [ ] Add organizations, projects, memberships, and authorization context.
- [ ] Implement PostgreSQL persistence and migration tooling.
- [ ] Build the Electron security shell and device enrollment.
- [ ] Implement workspace registration and local path mapping.
- [ ] Implement outbound device connection with durable inbox/outbox.
- [ ] Execute one read-only agent run end to end.
- [ ] Add questions, approval, input, cancellation, and reconnect.
- [ ] Add write-enabled execution with local confirmation and plan revision binding.
- [ ] Distribute leases and realtime delivery across cloud replicas.
- [ ] Add KMS-backed secrets, object storage, retention, backup, and restore.
- [ ] Add production observability, limits, security testing, and release signing.

## Success Metrics

- [ ] Zero confirmed cross-tenant data exposure incidents.
- [ ] Zero cloud storage of local absolute workspace paths or device-local agent
      credentials.
- [ ] No duplicate local execution for an acknowledged command ID.
- [ ] No accepted event loss across tested disconnect and restart scenarios.
- [ ] At least 99.9% successful command delivery to eligible online devices within
      the defined latency objective.
- [ ] At least 99.9% durable cloud API availability for the initial production SLO.
- [ ] Restore drills consistently meet the approved RPO and RTO.
- [ ] Every write-capable run is linked to an approved plan revision, actor,
      device, workspace ID, permission scope, and audit trail.

## Explicit Non-goals For The First Release

- [ ] Do not provide arbitrary remote desktop or general-purpose shell access.
- [ ] Do not upload or index an entire repository in the cloud by default.
- [ ] Do not support unattended full-workspace execution without an explicit
      organization policy and local consent model.
- [ ] Do not replace Git hosting, CI/CD, source-ticket systems, or identity
      providers.
- [ ] Do not begin with multi-region active-active execution.
- [ ] Do not split the platform into independent microservices before operational
      evidence requires it.
