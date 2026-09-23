# Vibe Kanban Cloud

An online control plane for Vibe Kanban, plus the Electron application that executes its work locally.

This is a **new project nested inside** `vibe-kanban/`. It has its own pnpm workspace, its own dependencies,
and its own build. It does not import from the local application, does not modify it, and is not referenced by
it — the local-first tool at `vibe-kanban/` keeps working exactly as before. See
[`docs/migration-anchor.md`](docs/migration-anchor.md) for what was mapped across and why.

## The idea

The cloud coordinates. The device executes. Source code, Git credentials, agent logins, and absolute paths
stay on the user's machine: a workspace crosses the wire as an identifier, and only the Electron connector
knows which directory that identifier means.

## Layout

```
cloud/
├─ packages/contracts/        the protocol both planes compile against — envelopes, state machines,
│                             permissions, redaction, validators, signing (framework-free)
├─ apps/cloud-api/            NestJS 11 + PostgreSQL (pg, no ORM) + Socket.IO
├─ apps/electron-connector/   Electron main/preload/renderer, device keypair, workspace map,
│                             encrypted SQLite inbox/outbox, child-process supervision
├─ apps/web/                  React 19 + Vite + Tailwind v4 console
├─ docs/                      architecture, migration anchor, roadmap coverage
└─ scripts/                   signing keygen, end-to-end verification
```

The API follows the conventions of `project-taskmanagement/source/backend`: feature modules with
`controllers/`, `dto/`, `repositories/`, `services/`, `types/`, `utils/`; `@nestplatform/transactional` with
`PgTransactionAdapter` for transactions; parameterized SQL with row mappers instead of an ORM.

## Running it

```bash
cd vibe-kanban/cloud
pnpm install

# 1. Database
docker compose up -d postgres

# 2. API configuration
cp apps/cloud-api/.env.example apps/cloud-api/.env
pnpm keygen >> apps/cloud-api/.env     # appends the ed25519 command signing keypair
#   then set JWT_SECRET to 32+ random bytes, e.g. openssl rand -base64 48

# 3. Run
pnpm --filter @vibe-kanban-cloud/contracts build
pnpm api:dev          # http://127.0.0.1:8090, Swagger at /docs
pnpm web:dev          # http://127.0.0.1:5174
pnpm connector:dev    # the Electron app
```

Migrations run at startup under a Postgres advisory lock, so several replicas can boot together.

## Trying the whole loop

1. In the console, register an account, create an organization and a project.
2. Register a workspace and copy its ID.
3. In the connector, enroll against the cloud URL and the organization ID, then map that workspace ID to a
   local directory.
4. Back in the console, start a read-only run with the `echo` runtime and watch the transcript stream.
5. Tick **Allow writing to the workspace** and start another: the console raises an approval, and the
   connector asks for your consent on the machine before anything runs.

`echo` is a real runtime that needs nothing installed, which is what makes step 4 work on any machine. The
`codex` and `claude-code` command lines are written but have not been exercised.

## Verification

```bash
pnpm --filter @vibe-kanban-cloud/contracts test   # 55 protocol/signing/redaction tests
pnpm --filter cloud-api exec jest                 # 15 approval-binding and config tests
pnpm --filter electron-connector test             # 11 path-containment tests
pnpm verify                                       # end-to-end, with Postgres and the API running
```

`pnpm verify` simulates a device speaking the real protocol and asserts the properties the roadmap names:
tenant isolation, signed commands, idempotent runs, contiguous event sequences, deduplicated redeliveries,
approval binding, and refusal of a revoked device.

## What is not built

[`docs/roadmap-coverage.md`](docs/roadmap-coverage.md) is the item-by-item accounting. The larger gaps:
OIDC, KMS-backed provider credentials, object storage and artifacts, retention and deletion, backup drills,
OpenTelemetry, rate limiting, concurrency and budget limits, signed Electron releases, and the local-to-cloud
data migration path.
