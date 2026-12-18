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
| WS-17 | Skill capability categories | Closed | Swap requirement providers without changing planning, preserve evidence and review gates, and keep existing skill references. A live external-source pilot requires a project task link. |
| WS-18 | Provider and workflow consistency | Closed | Keep shared guidance provider-neutral, align planning and checkout with core gates, and verify existing adapters and project bindings. |
| WS-19 | Project-owned platform integrations | Closed | Remove bundled third-party platform skills and provider workflow defaults. Use temporary generic source fixtures to verify capability selection. |
| WS-20 | Remove empty provider wrappers | Closed | Keep `code-exploration` and `project-knowledge` as capability contracts while removing bundled wrappers that perform no provider work. |
| WS-21 | Name skills by responsibility | Closed | Rename skills and verify workflow references, discovery, and documentation. |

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

## WS-17 plan — Skill capability categories

**Goal.** Let a workflow specify what it needs and let project configuration select the skill or connector that supplies it. A project using one requirement system can run the same planning workflow as a project using another requirement system. Agent work and approval remain in SDD Space. This is a design proposal for review before implementation.

### Current behavior and proposed contract

`sdd-space/workspace/skills.mjs` derives `core` and `plugin` from workflow references. The workflow parser treats `skills:` as concrete skill names. Planning also names particular code and memory tools in prose. Keep existing role semantics, skill paths, and named stage dependencies. Introduce capability categories as an additive way to resolve interchangeable providers.

| Category | Contract | Examples |
| --- | --- | --- |
| `requirement-source` | Fetch an identified source item and return its content, identity, version when available, and evidence. | External task, issue, work item, or user-supplied source |
| `project-knowledge` | Retrieve applicable specifications, decisions, rules, and relationships with revision references. | Project knowledge service through its configured read interface |
| `project-memory` | Retrieve related historical agent observations and pointers with their provenance. | AgentMemory |
| `code-exploration` | Locate the affected repository behavior and cite code or tests at the inspected revision. | Configured code index or targeted source reads |

Start with these four categories. Add capabilities such as `clarification-channel` or `design-source` when a workflow needs interchangeable providers for them. `Brainstorm`, `Clarifier`, and fixed workflow handoffs can keep their names because they provide shared project method and routing. Map skills by what they actually provide. A GitHub skill may later expose both requirement reading and question delivery, each with its own permissions.

Classify the existing skills by purpose as part of the migration. The first implementation contract concerns the context providers above, while the following map captures the other responsibilities:

| Responsibility | Current skills |
| --- | --- |
| Workflow coordination | `use-sdd-space`, `implement-tickets` |
| Decision analysis and clarification | `analyze-evidence`, `clarify-decisions` |
| Specification and design documentation | `write-product-specs`, `map-product-features`, `extract-design-system` |
| Source and question-channel integration | project-configured requirement-source adapters |
| Execution support | `prepare-git-worktrees`, `delegate-parallel-tasks` |

Projects may expose tools through provider skills or existing skill metadata that satisfies a capability contract. The workspace does not provide default wrappers for `code-exploration` or `project-knowledge`. `map-product-features` consumes code exploration to produce product documentation, while `extract-design-system` produces a design contract. Their output responsibilities are distinct from the context providers they consume.

Proposed skill metadata uses scalar values supported by the current frontmatter parser:

```yaml
name: project-source
description: Fetch a referenced source item and capture its requirements and source evidence.
metadata:
  capabilities: requirement-source
  source-types: project-tracker
```

Use a comma-separated scalar for skills that provide multiple capabilities. Workflows should request categories with a proposed additive stage field such as `capabilities: requirement-source`. Keep `skills:` for literal skill references. Define required versus optional behavior per stage. A referenced external ticket requires source retrieval or explicitly supplied source material. Memory enriches context, and code exploration may fall back to targeted reads when the project permits it. A mandatory pinned Context Bundle or required project rule must still be available under the active workflow policy.

### Provider selection

1. Resolve the project, the target repository scope, and what the user referenced. A source URL can identify the source type, while a short human-readable ID alone may need a project binding. Prefer a provider explicitly requested by the user when it is available and authorized for that source. Otherwise use the project default for the matching category and source type.
2. If no project binding applies, select an unambiguous installed provider that supports the source reference and the current project scope. Check its readiness with the configured tool connection. If multiple choices remain or a required provider is unavailable, surface the missing decision or input. Accept user-supplied contents or an existing snapshot only when the workflow permits that fallback, and record its freshness and origin.
3. Resolve each category independently and record the selected provider, scope, and any fallback. Discovery and a declared capability never grant permissions. Reads, external write-back, and SDD mutations continue to use the applicable actor scope and approval gates.

For the first slice, use project-local `PROJECTS.md` instructions to express bindings in a structured block that the resolver can validate. For example, the proposed project binding shape is:

```yaml
capability-bindings:
  requirement-source:
    project-tracker: project-source
  code-exploration: <project-exploration-provider>
  project-knowledge: <project-knowledge-provider>
  project-memory: project-memory-provider
```

The names above are registered skills. Their tool readiness depends on the connections installed for the project. The workspace resolver reads the applicable bindings when the workflow runs. The Engine's strict `project.yaml` schema can be extended separately if the pilot establishes a need for stored, revisioned bindings consumed by the Engine.

### Source intake and evidence

1. The user supplies a source link or an ID resolvable in the project's configured source system. The selected `requirement-source` provider fetches the exact item with the project's read access. Capture its stable identity, title, canonical URL, revision or last-edited timestamp when exposed, captured requirements, and relevant links or attachments. Preserve the difference between page text, comments, and inaccessible content.
2. Hand the source snapshot to SDD through existing contracts. For a workspace ticket, keep `source_type`, `source_id`, `source_url`, `source_snapshot`, and `source_evidence`. An SDD Engine flow uses `source_import` with the fetched text and pins the resulting source revision through its Context Bundle. Reuse the same external identity when refreshing. Workspace `source_*` fields do not constitute a versioned Engine Context Bundle.
3. Retrieve applicable requirements, decisions and invariants from the project graph. Use memory to find prior decisions or failed approaches and verify them against their sources. Explore the target repository for current behavior, constraints, and tests. Keep each finding attributed so Brainstorm can distinguish requested behavior, approved decisions, historical observations, and existing behavior.
4. Use Brainstorm for material gaps or conflicts and Clarifier when a human decision remains. Produce an SDD specification and execution plan with source citations. Preserve plan approval, local review, and PR gates. If a refreshed source changes approved scope or acceptance, route the changed specification or plan for review and rely on the existing approval invalidation behavior.

### Implementation slices after plan approval

- [x] Define category contracts, metadata, project binding rules, and provider readiness outcomes. Document one common integration template and classify existing skills against the contracts they provide.
- [x] Add category discovery/resolution and workflow round-trip support while preserving literal `skills:` references. Expose candidate and resolution information through the existing skill and workflow read paths. Verify authoring through CLI/API and save/reload through the workflow editor's API.
- [x] Deliver a read-only source adapter as the first interchangeable provider alongside a second generic fixture adapter. Migrate task planning intake and exploration, shared source-intake references, and the task-implementer entry point to request capabilities. Verify a source swap with fixtures and preserve provenance through specification and plan review.
- [x] Migrate interchangeable code exploration, documentation intake, and clarification channel dependencies. Keep fixed methodology and workflow handoffs explicit. Expose capabilities in the Skills search and stage editor.

### Acceptance and verification

- Run the same planning workflow with two source fixtures by changing only the reference and project binding. Verify a real read-only fetch when an accessible project source is supplied.
- Test explicit provider selection, two projects with different bindings, source mismatch, ambiguity, unavailable credentials, missing optional memory, and the approved code-read fallback. Verify project boundaries and stable source identity on retry.
- Verify a plan with attributed source, graph, memory, and code evidence. Exercise an expected code difference, an unresolved conflict requiring Clarifier, and a material source refresh after approval.
- Verify existing skills without capability metadata, workflows using named skills, skill discovery, and workflow/editor round-trips. Confirm approval and external messaging gates still apply.

### Implementation evidence

57 workspace tests, TypeScript, and the frontend build passed. All 82 SDD contract and persistence tests passed across the sandboxed suite and the focused rerun of its loopback MCP test with binding allowed. CLI fixtures exercised both requirement providers through one planning workflow, preserved source identity and plan evidence, and re-armed approval after a material specification change. API tests exercised provider selection and workflow duplication, save, and reload. Skill validation and static relative-link and workflow-gate checks passed. The source tests use generic fixture contents. Live capture and completeness can be verified once a specific accessible project source is supplied.

## WS-18 evidence

Shared workflows and capability references no longer name a particular requirement provider or code-navigation product. Provider-specific details remain project-owned. Planning retains the approval gate, clarification returns to planning, and implementation explicitly uses the ticket worktree procedure. Existing literal `skills:` stage dependencies remain intact while `capabilities:` are additive. Resolver tests cover project bindings, source ambiguity, incompatible providers, and unavailable providers. The integration and workspace test suites pass. A separate `graphify-out/` working artifact remains untracked and was not included in the implementation commits.

## WS-19 evidence

Removed bundled external platform adapters and the platform-specific source workflow. Project integrations now supply external source, memory, channel, and delivery capabilities. Capability tests install generic providers only in temporary workspaces. Resolver, CLI source refresh and reapproval, workflow round-trip, and API tests passed, together with TypeScript and static skill-link and workflow-handoff checks. Existing SDD methodology and product-specific knowledge access remain in the workspace.

## WS-20 evidence

Removed `repository-exploration` and `sdd-space-knowledge` because they only repeated generic capability instructions and did not execute a provider. The `code-exploration` and `project-knowledge` contracts remain available for project-owned adapters. Skill-link checks, workflow-dependency checks, TypeScript, and all 57 workspace tests passed.

## WS-21 — Test-driven implementation workflow

Status: Implemented on the current branch and awaiting local review. Goal: enforce Red–Green–Refactor cycles using project-owned test runners through a shared verification contract.

- [x] Add an opt-in per-test command report to the existing verification executor and preserve the existing command report and program registration.
- [x] Verify that assertion failure, passing, skipped, partial and empty selection, runner error, and inconsistent exit status produce distinct evidence.
- [x] Update task planning and implementation to define and execute small test-first cycles, with final verification and local review.
- [x] Validate executed assertion-based cycles with `pnpm sdd tdd-check --root <final-checkout> --input <execution.json>`.
- [x] Pilot Node test runner, Python unittest, and Go test using temporary project-owned adapters. Each runner reported the expected assertion failure at Red and passed after both the minimal change and refactoring.
- [ ] Complete the local review of the verified slices.
- [x] Enforce configured TDD checks in managed verification before delivery review. Publish actual cycle outcomes with the trusted test report.

The executor regression tests first failed on the previous command contract, then passed with the structured report and missing-test detection. The workflow test first failed on the previous checkout edge, then passed with the test baseline stage. The integration test confirms normalized cases survive configuration loading, native command execution, artifact publication and trusted receipt retrieval. The cycle contract rejects assertion changes, missing target cases, runner failures and missing post-refactor verification.

Verification: TypeScript passed; 85 contract and persistence tests passed; 58 workspace tests passed; the focused workflow, executor and cycle tests passed. The suites initially encountered loopback sandbox restrictions and passed when rerun with loopback available.

### WS-21 — Executed test gate

The CLI executes the native adapter on actual Red, Green and final Git snapshots. It hashes test inputs from disk, checks that the Red diff changes only declared test inputs, and enforces the expected test outcomes. The checked-in integration test runs a real Node test across all snapshots and checks rejection of caller-supplied outcomes, an empty or missing case, an always-passing report, and changed assertions. The managed verifier integration confirms a configured TDD check holds on missing snapshots and publishes the actual cycle report only after successful execution.

Verification for the execution gate: TypeScript passed, 88 contract tests and 58 workspace tests passed, and the focused native execution test passed again with the always-passing report rejection.

### WS-21 — Expected Red assertion and test quality

Status: Verified and awaiting local review. The executor matches the configured Red assertion before running Green and rejects a change in selected cases across the cycle. The CLI integration uses a native assertion and rejects a mismatched ID. Managed verification retains the observed ID in trusted evidence. Existing configurations may omit the ID and existing artifacts remain readable.

TypeScript, 90 contract tests, 58 workspace tests, eight evaluation tests, the production build and the local smoke test passed. Vite reported a chunk-size warning.
