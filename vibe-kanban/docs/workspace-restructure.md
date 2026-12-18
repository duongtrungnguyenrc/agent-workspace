# Workspace restructure

Use this tracker for the root workspace restructure. Preserve current CLI, HTTP, and SQLite behavior while organizing implementation by responsibility.

| Item | Scope                                     | Status      | Acceptance                                                                                         |
| ---- | ----------------------------------------- | ----------- | -------------------------------------------------------------------------------------------------- |
| WS-1 | Repository instructions and CLI inventory | Closed      | Record both entry points and their module ownership.                                               |
| WS-2 | Shared ticket modules                     | Closed      | Use responsibility-based names for shared ticket code and verify the existing consumers.           |
| WS-3 | Split CLI coordination                    | Closed      | Extract cohesive implementation from the CLI facade and verify the supported entry points.         |
| WS-4 | Integration verification                  | In progress | Verify type checking, contract, gateway, evaluation, build, and local smoke coverage.              |
| WS-5 | Migration and runtime naming              | Closed      | Use responsibility-based names for the internal ticket-type migration and CLI runtime definitions. |

## CLI inventory

| Entry point | Responsibilities                                                                                                                                  | Implementation                                                                                                          |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| `pnpm vk`   | Ticket CRUD and search, planning and approval, questions and review, progress and delivery tracking, skills, marketplaces and workspace workflows | `cli/index.mjs` dispatches through `cli/commands.mjs` and `cli/domain.mjs`. Express uses the same workspace operations. |
| `pnpm sdd`  | Project configuration, source import, work item and draft review, workflow runs, knowledge, policy, verification and Git delivery                 | `sdd/cli.mjs` calls the local application through HTTP for online commands.                                             |
| `sdd-mcp`   | Exposes selected workflow operations to agents                                                                                                    | `sdd/mcp.mjs` uses the local application boundary.                                                                      |

Keep the existing pnpm package and distribution entry points. Group shared code by feature within the package, with a separate package when an independent consumer needs one.

## WS-2 evidence

Ticket approval, plan, search, reads and history now reside under `tickets/application` and `tickets/persistence`. Workspace database initialization remains with SDD migrations in `sdd/persistence/workspace-database.ts`. TypeScript and all five focused database and boundary tests passed.

## WS-3 evidence

`tickets/application/ticket-service.mjs` serves the CLI and HTTP callers. Ticket classification and question rules have their own application modules. Workspace path discovery, workflow documents, skills and marketplace operations, and settings moved under `workspace/`. The CLI facade composes these modules and starts the server.

TypeScript and the Gateway suite passed. An isolated CLI workspace verified JSON workflow migration, classification, questions and answers, reload, and deletion. The deletion check also verified the ticket summary dependency is wired.

## WS-5 evidence

The ticket-type alias migration and CLI runtime definition variables use responsibility-based names. TypeScript, database baseline and runtime tests passed. Existing persisted schema and public contract fields retain their compatibility values.
