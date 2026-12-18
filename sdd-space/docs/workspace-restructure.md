# Workspace restructure

Use this tracker for the root workspace restructure. Preserve current CLI, HTTP, and SQLite behavior while organizing implementation by responsibility.

| Item  | Scope                                     | Status | Acceptance                                                                                                                   |
| ----- | ----------------------------------------- | ------ | ---------------------------------------------------------------------------------------------------------------------------- |
| WS-1  | Repository instructions and CLI inventory | Closed | Record both entry points and their module ownership.                                                                         |
| WS-2  | Shared ticket modules                     | Closed | Use responsibility-based names for shared ticket code and verify the existing consumers.                                     |
| WS-3  | Split CLI coordination                    | Closed | Extract cohesive implementation from the CLI facade and verify the supported entry points.                                   |
| WS-4  | Integration verification                  | Closed | Verify type checking, contract, gateway, evaluation, build, and local smoke coverage.                                        |
| WS-5  | Migration and runtime naming              | Closed | Use responsibility-based names for the internal ticket-type migration and CLI runtime definitions.                           |
| WS-6  | Source README                             | Closed | Document architecture, setup, workflows, security, operations and verification of the restructured workspace.                |
| WS-7  | Unified SDD command naming                | Closed | One public SDD CLI, collision-free ticket commands, SDD labels, updated scripts, workflows, docs and release.                |
| WS-8  | SDD Space product rename                  | Closed | Rename package, source, skills, CLI metadata and storage defaults. Verify upgrades can still open existing data.             |
| WS-9  | Knowledge-driven SDD skill                | Closed | Rename the skill, guide graph and tool usage, preserve ticket contracts, and update workflow and dispatch references.        |
| WS-10 | Agent project MCP tools                   | Closed | Provide project intake, graph retrieval, proposal and workflow tools over MCP. Keep review and runner authority scoped.      |
| WS-11 | Ticket worktrees for source projects      | Closed | Require one ticket-named worktree per affected source repository, with reuse and repository checks.                          |
| WS-12 | Ticket worktree command                   | Closed | Create or reuse ticket worktrees in one command with explicit project paths and base refs. Verify batch preflight and retry. |
| WS-13 | Remove model Gateway                      | Closed | Remove Gateway server, UI, runtime and SDK dependencies. Verify SDD, MCP, workspace security and stored data.                |
| WS-14 | Common skill structure                   | Closed | Align the template and all tracked skills to five sections. Verify scaffolding and preserve workflow metadata and references. |
| WS-15 | 5W1H clarification                        | Closed | Add a reusable brainstorm skill and integrate source comparison into clarification before questions are recorded or routed. |
| WS-16 | Clarification question writing | Closed | Give Clarifier audience-specific guidance on context, evidence, mentions, and answerable questions. Verify examples against the ticket format. |

## CLI inventory

| Entry point       | Responsibilities                                                                                                                                  | Implementation                                                                                                          |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| `pnpm sdd ticket` | Ticket CRUD and search, planning and approval, questions and review, progress and delivery tracking, skills, marketplaces and workspace workflows | `cli/sdd.mjs` routes ticket commands through the workspace command handler. Express uses the same workspace operations. |
| `pnpm sdd`        | Project configuration, source import, work item and draft review, workflow runs, knowledge, policy, verification and Git delivery                 | `sdd/command.mjs` calls the local application through HTTP for online commands.                                         |
| `sdd-mcp`         | Exposes selected workflow operations to agents                                                                                                    | `sdd/mcp.mjs` uses the local application boundary.                                                                      |

Keep the existing pnpm package and distribution entry points. Group shared code by feature within the package, with a separate package when an independent consumer needs one.

## WS-2 evidence

Ticket approval, plan, search, reads and history now reside under `tickets/application` and `tickets/persistence`. Workspace database initialization remains with SDD migrations in `sdd/persistence/workspace-database.ts`. TypeScript and all five focused database and boundary tests passed.

## WS-3 evidence

`tickets/application/ticket-service.mjs` serves the CLI and HTTP callers. Ticket classification and question rules have their own application modules. Workspace path discovery, workflow documents, skills and marketplace operations, and settings moved under `workspace/`. The CLI facade composes these modules and starts the server.

TypeScript and the Gateway suite passed. An isolated CLI workspace verified JSON workflow migration, classification, questions and answers, reload, and deletion. The deletion check also verified the ticket summary dependency is wired.

## WS-5 evidence

The ticket-type alias migration and CLI runtime definition variables use responsibility-based names. TypeScript, database baseline and runtime tests passed. Existing persisted schema and public contract fields retain their compatibility values.

## WS-4 evidence

- The workspace checkout passed TypeScript, 82 SDD contract and persistence tests, 8 evaluation tests, production build and release packaging, plus the local CLI, HTTP, and browser-shell smoke test.
- The Gateway suite passed 265 tests with one installed-runtime detection skip.
- An archive of the restructure commit also passed TypeScript, its 78 SDD tests and 265 Gateway tests with the same skip. The archive reused installed dependencies and excluded other uncommitted workspace changes.
- Bundled and source help output matched for both CLI entry points.

## WS-6 evidence

The Vietnamese source README documents setup, architecture, feature boundaries, ticket and SDD workflows, operations, and the distribution. All nine Mermaid diagrams parsed. Local links and heading anchors passed. An isolated workspace verified configuration, login, run creation and status, source import, backup and restore, and the Kanban ticket walkthrough.

## WS-7 evidence

The public CLI and release use one `sdd` entry point. Ticket commands use the `ticket` namespace, while direct noncolliding commands and numeric ticket arguments also work. Project/run commands keep their existing options. Scripts, CI, IDE tasks, skills, workflow instructions, visible ticket labels and session cookie use SDD naming. Prior ticket labels remain readable for existing references. Database paths, repository folder and environment-variable storage contracts are retained. LAN users must sign in again after the cookie rename.

Verification passed: TypeScript, 82 SDD contracts, 265 Gateway tests (one optional runtime skip), 25 focused mention/security tests, 8 evaluations, production build, local smoke and bundled ticket/project CLI checks.

## WS-8 evidence

The source package, ticket-control skill, build scripts, package metadata, configuration names, local storage defaults, visible product strings, and agent/runtime identifiers now use SDD Space. Upgrade readers still recognize existing data and private credentials. The local workspace database was backed up, the idle server stopped, the database and sidecars moved to the SDD storage directory, and the server successfully restarted. SQLite integrity and the health endpoint passed. The private master key was copied to the SDD configuration directory.

Verification passed: frozen installation, TypeScript, 82 SDD contracts, 266 Gateway tests (one optional runtime skip), eight evaluations, production build, source and clean-snapshot smoke tests, and the storage transition test covering previous database and bundle formats. The existing Claude SDK lockfile repair is committed separately to make frozen clean installation reproducible.

## WS-9 evidence

The `use-sdd-space` skill prioritizes revisioned knowledge, context retrieval, specification and approval, execution checkpoints, evidence and verification. Its supporting references document the available MCP/CLI workflow and preserve the ticket-service contract. Workflow links, dispatch defaults, tests, README and release packaging use the new skill name. Skill Creator validation, CLI discovery, 13 dispatch tests, TypeScript and packaged-skill checks passed.

## WS-11 evidence

Skill Creator validation passed. Two temporary repositories at different depths under `source/` verified that ticket worktree paths are ignored by the workspace, registered under the corresponding repository, and checked out on the expected branch and base commit.

## WS-12 evidence

`pnpm sdd:worktree --help`, Skill Creator validation, and `node --test scripts/create-ticket-worktrees.test.mjs` passed. Temporary repositories verified batch creation and input validation, commit pinning, reuse with local edits, branch conflict detection, and preservation of source checkouts. The command also passed an end-to-end run through pnpm in a temporary workspace.

## WS-10 evidence

Project MCP uses the same authenticated local API contracts as the CLI, with a private project session file and a fixed tool catalog for intake, knowledge, proposals, workflow state, notification and evidence operations. The run MCP retains its machine credential and checkpoint lease restrictions. Review decisions, identity administration and trusted executor operations remain outside the project tool catalog. CLI commands remain available for developer use and existing callers. The skill and README now show project MCP setup and tool selection.

TypeScript, 82 contract tests, release packaging and the local CLI/API/MCP smoke test passed. The smoke test verifies developer source import, work-item creation, knowledge retrieval, proposal staging, start/retry and inspection over MCP, denial of viewer writes and immediate revocation. Existing run MCP tests continue to cover scope and lease binding.

## WS-13 evidence

Removed the model Gateway, provider and model routing, model proxy, integrated agent runtimes, dispatch and model-assist services, their UI and API surfaces, and Claude SDK dependencies. External agents continue to use project and run MCP with the SDD Engine. Shared workspace security and connector credentials retain their existing records through a transactional schema migration. Historical model execution tables are preserved as inactive data and are no longer initialized.

Verification passed: frozen offline dependency installation, TypeScript, 52 workspace tests, 82 SDD contract tests, eight offline evaluations, production release build and one end-to-end CLI/API/MCP smoke test. The database migration regression verifies security records and historical run preservation. The release has no model SDK dependencies. Restarted the idle local workspace after taking a checked SQLite backup. The live health endpoint returned 200 and the removed proxy, registry, assist, agent and operations endpoints returned 404. SQLite quick_check returned ok and the three shared security tables are present under workspace names.

Implementation commit: `5f5eb17`. All acceptance criteria passed.

## WS-14 evidence

All nine tracked skills and the creation template use Overview, When to Use, How to Use, How to Verify, and Do and Don’t. Skill Creator validation passed on standard frontmatter, with SDD Space's workflow extension checked independently against the existing workflow files. Original skill metadata and reference links were verified. Creating skills through the workspace service with and without the template produced the expected sections in temporary workspaces. TypeScript and `git diff --check` passed.

## WS-15 evidence

Brainstorm uses 5W1H to compare applicable sources, distinguish expected changes from unresolved decisions, and give Clarifier only the questions that materially affect the work. It is exposed at the relevant analysis stages of clarification, planning, implementation, documentation, design extraction, and codebase bootstrap. Skill Creator validation and CLI discovery passed. The SDD workflow parser confirmed all six skill links and verified that stage targets and gates stayed identical. `git diff --check` passed.

## WS-16 evidence

Clarifier links to a question-writing reference with examples for all four audiences, source citation guidance, neutral question framing, and verified recipient mentions. The examples passed CLI dry-run and recording in a temporary workspace. The UI question parser verified context, answer choices, and attribution of an inline answer. Skill Creator validation of standard frontmatter and workflow parser checks for unchanged stages, branches, and gates passed. `git diff --check` passed.
