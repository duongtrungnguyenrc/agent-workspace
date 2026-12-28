# SDD Space Conventions

## Start here

- Project: `sdd-space`
- Inspected revision: `8c21f03`
- Read [structure.md](structure.md) with this document before planning or implementation.
- Root commands: `pnpm sdd:check`, `pnpm sdd:test:local`, `pnpm sdd:test:contracts`, `pnpm sdd:build`.

## Mandatory rules

| ID | Required rule | Scope | Basis | Evidence | Verification |
| --- | --- | --- | --- | --- | --- |
| CON-001 | Preserve public CLI and MCP operation names unless a migration contract is approved | CLI/MCP | Observed | `cli/commands.mjs`, `sdd/interfaces/mcp-workspace.mjs` | focused CLI/MCP tests |
| CON-002 | Keep runtime state persisted in SQLite; do not rely on agent context/session memory | Runtime | Observed | `sdd/persistence/workspace-database.ts`, ticket execution tables | persistence/runtime tests |
| CON-003 | Register native agent hooks as adapters to shared runtime operations | Hooks | Observed | `cli/agent-native-hook.mjs`, assignment/context modules | hook/runtime tests |
| CON-004 | Keep schema changes transactional and migration-compatible | Persistence | Observed/Enforced | `initializeSchema`, `ensureColumn`, `writeTransaction` | contracts and local smoke tests |
| CON-005 | Put runtime policy and stage transitions under runtime control rather than duplicating them in prompts | Runtime/workflow | Documented | roadmap request and execution modules | policy/transition tests |
| CON-006 | Add or update native tests in the same slice as behavior changes | All | Documented/Observed | `sdd-space/tests/` | relevant native runner |

## Verification

- Type check/package check: `pnpm sdd:check`
- Local smoke: `pnpm sdd:test:local`
- Contracts/filesystem: `pnpm sdd:test:contracts`
- Workspace tests: `pnpm --filter sdd-space test:workspace`
- UI build: `pnpm sdd:build`

Run the smallest relevant suite during red/green development, then the complete applicable suite before local review.

## Exceptions and open items

- Existing dirty runtime changes must be characterized and preserved; do not reset or rewrite them without explicit approval.
- Project rules are workspace-maintained even though `source/` currently contains no independently registered source project.
- The final runtime boundary and package layout are decisions for the approved implementation plan, not assumptions in these rules.

