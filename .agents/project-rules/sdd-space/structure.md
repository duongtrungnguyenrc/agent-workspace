# SDD Space Structure

## Start here

- Workspace root: repository root (`.`)
- Inspected revision: `8c21f03`
- Project: `sdd-space`
- Stack: Node.js ES modules, TypeScript application modules, SQLite, Express/HTTP, MCP SDK, React/Vite UI.
- Relevant dirty changes at extraction: runtime foundation files in CLI, MCP, ticket application/context, persistence, and local smoke tests were modified or untracked.
- Entry points: `sdd-space/cli/sdd.mjs`, `sdd-space/cli/commands.mjs`, `sdd-space/sdd/interfaces/mcp-workspace.mjs`, `sdd-space/server/index.ts`, `sdd-space/ui/src`.

| Task | Start with | Then inspect | Focused verification |
| --- | --- | --- | --- |
| Add runtime execution behavior | `sdd/runtime/execution/agent-execution.mjs`, `sdd/runtime/workflow/tool-guardrails.mjs` | `sdd/persistence/execution-repository.mjs`, `workspace-database.ts`, assignment/context modules, CLI/MCP entry points | `pnpm sdd:test:local`; relevant workspace tests |
| Add ticket/workflow behavior | `tickets/application/ticket-service.mjs` | persistence and workflow modules, MCP/CLI adapters | `pnpm sdd:test:contracts`; `pnpm sdd:test:local` |
| Change agent context | `tickets/application/context/agent-context.mjs`, `sdd/runtime/context/assignment-context.mjs` | assignment and budget modules, MCP/CLI hooks | relevant tests under `sdd-space/tests/` |
| Change database state | `sdd/persistence/workspace-database.ts` | transaction, ticket persistence, migration callers | contract and local smoke tests |

## Project and unit map

| Unit | Responsibility | Public/entry boundaries | Evidence |
| --- | --- | --- | --- |
| CLI | Parse commands and invoke workspace operations | `cli/sdd.mjs`, `cli/commands.mjs`, `cli/args.mjs` | `cli/` |
| MCP | Expose workspace operations to MCP clients | `sdd/interfaces/mcp-workspace.mjs` | MCP tool registrations |
| Runtime foundation | Agent assignments, execution state, policies, context, checkpoints | `sdd/runtime/agent-runtime.mjs`, `tickets/application/context/agent-assignment.mjs` | `sdd/runtime/`, `sdd/persistence/execution-repository.mjs` |
| Tickets/workflows | Ticket lifecycle, revisions, approvals, workflow guidance | `tickets/application/*`, `workspace/workflows.mjs` | ticket and workflow modules |
| Persistence | SQLite schema, migrations, transactions, knowledge/history | `sdd/persistence/*`, `tickets/persistence/*` | database initialization |
| HTTP/server/UI | Local/server/API/UI surfaces | `server/*`, `ui/src/*` | server and UI entry points |

## Execution and integration

- Workflow runs use `workspace/engine-config.ts`, `sdd/runtime/phases/`, `sdd/persistence/workflow-run-repository.ts` and `cli/hook-runtime.mjs`. Check `tests/cli/phase*.test.ts` and `workflow-runs.test.ts`. The trace API lives in `server/workflow-runs.ts` and the Plan tab uses `ui/src/components/WorkflowExecution.tsx`.

- CLI/MCP/HTTP operations converge on application/domain modules and SQLite persistence.
- Ticket approval may open execution state tied to an approval event and revision.
- Agent assignment/context/hook modules derive scoped context and checkpoints.
- The execution repository owns runtime SQL; callers own transactions that also mutate ticket or assignment state.
- Native hooks should be adapters to runtime operations rather than independent workflow engines.
- Database migrations must preserve existing workspace security tables and ticket history.

## Feature implementation

For runtime behavior, start from the closest application module and its public CLI/MCP adapter, add persistence/event changes in the same slice, and mirror tests in `sdd-space/tests/`.

For workflow behavior, trace `ticket-service.mjs` → workflow modules → persistence/history → CLI/MCP registration.

## Maintenance

Characterize observable behavior before refactors. Trace failures from public CLI/MCP/HTTP entry points to application modules and SQLite, then run the smallest native regression suite before broader checks.

