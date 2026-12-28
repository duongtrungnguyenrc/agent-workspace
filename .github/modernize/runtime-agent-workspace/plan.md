# Runtime-driven Agent Workspace — Architecture & Implementation Plan

## Status

Implementation started with WS-33. Slice 0 is complete. The pilot persists execution transitions, checkpoints and policy in SQLite and provides stage-selected context plus on-demand skill, source and linked-knowledge reads. RT-25 through RT-28 add workspace-scoped native hooks, graph-first work intake, current-context gates for specification and approval, ordered checklist steps, and native TDD evidence bound to the approved assignment and candidate. This is an opt-in path, not a cutover. Trusted Codex execution, project graph coverage, multi-criterion evidence, migration, recovery and concurrency validation, and token/compliance benchmarks remain open.

## 1. Goal and constraints

Rebuild SDD Space toward a runtime-centric Agent Workspace: context, workflow/policy, capability/evidence, and execution state are runtime-managed components rather than primarily prompt/skill-driven instructions.

The rebuild must preserve the local-first workspace, existing ticket and knowledge model where compatible, and public CLI/MCP behavior during migration. The in-repo strategy is an incremental rebuild, not a clean-room deletion of the existing system.

## 2. Current architecture assessment

### Evidence

- Inspected checkout: `8c21f03`.
- Workspace entry points converge through `sdd-space/cli/` and `sdd-space/sdd/interfaces/mcp-workspace.mjs`.
- Tickets and knowledge are application/persistence modules under `sdd-space/tickets/` and `sdd-space/sdd/persistence/`.
- SQLite schema currently mixes ticket/workflow/history and emerging execution tables (`ticket_agent_assignments`, `ticket_executions`, `ticket_execution_policies`, `ticket_execution_checkpoints`).
- Agent context, assignment, policy, hooks, and execution modules already exist as partially dirty/untracked runtime foundation work.
- Skills/workflows remain workspace-managed resources and are still exposed through CLI/MCP.

### Main findings

1. Runtime state is only partially separated: execution concepts exist, but workflow/policy/capability/evidence remain distributed across ticket guidance, workflow JSON/instructions, application modules, and agent-facing prompts.
2. Compatibility boundaries are implicit; CLI/MCP names are adapter surfaces rather than a formal runtime API contract.
3. Context is assembled in application modules and may still depend on caller-selected prompts/skills; it needs a centralized budgeted context service.
4. Policy, stage transitions, checkpoint/recovery, evidence, and verification are not yet modeled as one consistent runtime lifecycle.
5. Existing dirty work must be characterized before extending it; there is no evidence in this assessment that it is complete or regressions-free.

## 3. Target runtime boundaries

### Workspace Runtime

- Owns workspaces/projects and runtime configuration.
- Coordinates lifecycle, sessions, assignments, and persistent state.
- Exposes stable application operations to CLI/MCP/HTTP adapters.

### Execution Runtime

- Owns execution/session records, stages, transitions, checkpoints, resume/recovery, and event append.
- Treats agent sessions as ephemeral workers over persistent execution state.

### Context Runtime

- Accepts a task/execution/capability request and assembles budgeted, provenance-bearing context.
- Separates workspace/project/task/stage/capability context.
- Supports lazy retrieval and a recovery snapshot.

### Workflow & Policy Runtime

- Loads workflow definitions separately from execution state.
- Computes permitted stages/actions and approval gates.
- Evaluates pre/post conditions and records violations/evidence.

### Capability Runtime

- Models capability separately from skill/tool.
- Resolves capability, required tool/harness and permissions for a task/stage.
- Keeps capability conditions and policy decisions runtime-owned.

### Evidence Runtime

- Records verification/evidence references from source, Git, tests/build/CI.
- Associates evidence with task, revision, execution and stage gate.
- Provides independent pass/fail input to transitions.

### Integration Adapters

- Claude/Codex/native hooks and MCP/CLI/HTTP translate external events into runtime commands.
- Platform-specific hook differences stay in adapters.

## 4. Proposed package/module layout

Keep migration incremental inside `sdd-space/`, with an explicit runtime boundary:

- `sdd/runtime/` — public runtime application services and orchestration.
- `sdd/runtime/execution/` — state machine, sessions, checkpoints, recovery.
- `sdd/runtime/context/` — context assembly, budgets, provenance, retrieval.
- `sdd/runtime/workflow/` — definitions, transitions, approvals, policy evaluation.
- `sdd/runtime/capability/` — capability definitions/resolution/permissions.
- `sdd/runtime/evidence/` — evidence collection and gate verification.
- `sdd/persistence/` — SQLite/runtime repositories and migrations.
- `cli/`, `sdd/interfaces/`, `server/` — adapters.

This is a target boundary, not permission to rename or move all modules immediately.

## 5. Execution slices

### Slice 0 — Characterize and freeze compatibility

- Characterize existing ticket, CLI/MCP, workflow, and agent-context behavior.
- Establish baseline tests for dirty runtime foundation work.
- Document compatibility contract and the adapter operations that must remain stable.
- Decide whether dirty runtime files are retained, replaced, or consolidated.

Acceptance: baseline command/test evidence recorded; public CLI/MCP operation inventory accepted; no reset of unrelated dirty work.

Compatibility baseline: `pnpm sdd:test:local` passed 3/3 on `8c21f03` plus the existing runtime changes. Preserve CLI `agent-assign`, `agent-hook`, `agent-native-hook`, `agent-context`, `agent-evidence`, `start`, `verify`, and `local-review` (all under `ticket`); preserve MCP `ticket_agent_context`, `ticket_agent_hook`, `ticket_assignment_context`, `ticket_assignment_source`, `ticket_move`, and `ticket_request_review`. The pilot remains the migration baseline rather than being discarded.

### Slice 1 — Runtime foundation

- Consolidate execution/session state, events, transitions, checkpoints and policy persistence.
- Add a runtime API independent of CLI/MCP.
- Separate execution definition/revision from mutable execution state.
- Route existing execution, transition, checkpoint, and context-delivery queries through the runtime repository boundary (RT-15). Preserve caller-owned transactions and verify rollback when transition storage fails.

Acceptance: execution can be created/resumed/recovered after a session restart; invalid transitions fail; existing ticket approval flow remains compatible.

### Slice 2 — Context runtime

- Introduce centralized context assembly with category, priority and byte budget. RT-16 adds opt-in categories for assigned responses without changing checkpoint inputs. RT-17 adds stage-aware defaults under pinned project policy.
- Record requested/provided/omitted context provenance and revisions.
- Support lazy source/knowledge retrieval.
- RT-18: allow one installed skill document per assigned MCP request under a deny-by-default pinned execution policy. Return bounded, redacted content and its revision without loading references or refreshing the checkpoint (CON-001, CON-002, CON-005, CON-006).
- RT-19: persist successful on-demand skill delivery metadata under the active execution, separately from checkpoint deliveries (CON-001, CON-002, CON-004, CON-005, CON-006).
- RT-20: persist successful scoped source delivery metadata without storing code or changing the response or checkpoint (CON-001, CON-002, CON-004, CON-005, CON-006).
- RT-21: retrieve linked knowledge for a current assignment within the pinned context budget and record delivered revisions without refreshing the checkpoint (CON-001, CON-002, CON-004, CON-005, CON-006).
- Reuse but do not duplicate assignment/context/hook logic.

Acceptance: context output is budgeted and reproducible; recovery restores or refreshes context without full skill/workflow loading.

### Slice 3 — Workflow and policy runtime

- Separate workflow definitions from execution state.
- Runtime-owned stage/action transitions and approval gates.
- Pre/post action checks and violation recording.
- Hook/CLI/MCP calls go through policy-checked runtime operations.
- RT-22: route managed starts through one transactional ticket operation across CLI, MCP and HTTP without changing unmanaged moves (CON-001, CON-002, CON-005, CON-006).
- RT-23: record authenticated, typed preflight denials under the active execution without advancing its stage (CON-001 through CON-006). Enforcement and evidence for actual tool actions remain separate acceptance work.

Acceptance: prohibited transitions/actions are rejected; policy/approval decisions are persisted and observable.

### Slice 4 — Capability runtime

- Model capability, skill and tool distinctly.
- Resolve capability + harness/tool permissions for task/stage.
- Link capability to instructions/docs/tools without loading instructions automatically.

Acceptance: capability resolution is deterministic for assigned test cases and no capability bypasses stage policy.

### Slice 5 — Evidence runtime

- Normalize evidence references and verification requirements.
- Collect source/Git/test/build/CI evidence.
- Bind evidence to task/revision/execution.
- Gate stage transitions on required evidence.

Acceptance: stage transitions expose required evidence and pass/fail result; evidence survives session restart.

### Slice 6 — Hook and plugin adapters

- Integrate Claude/Codex/native lifecycle event adapters.
- Normalize before/after-action and subagent lifecycle events.
- Handle platforms lacking hooks through explicit fallback/limitations.
- Package adapter configuration and compatibility metadata.

- RT-24: persist native session correlation under the current execution and assignment using a fingerprint, and link each session to its latest context checkpoint (CON-001 through CON-006).
- RT-25: register workspace-scoped Codex project hooks and ship the Claude Code local plugin without embedding credentials (CON-001, CON-003, CON-005, CON-006).
- RT-26: preflight managed MCP start/review calls and persist authenticated post-tool, subagent and session-end observations. Observations do not transition workflow or attest verification (CON-002 through CON-006).
- RT-27: bind managed stdio MCP calls to the assignment supplied in the process environment instead of exposing the token in tool requests (CON-001, CON-003, CON-005, CON-006).

Acceptance: supported harnesses can start/resume runtime execution; unsupported hooks degrade explicitly.

### Slice 7 — Migration and benchmarks

- Convert/migrate existing skills/workflows incrementally.
- Integrate MCP tools and ticket/knowledge graph.
- Validate state/data consistency and recovery.
- Benchmark input-token/context cost and workflow/policy/evidence metrics.

Acceptance: reported baseline/final measurements use reproducible scenarios; recovery and multi-agent cases pass; migration compatibility documented.

Initial cutover inventory (no removals yet):

| Current execution path                                                                                                                  | Runtime replacement required before cutover                                                                             |
| --------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| `AGENTS.md` and `task-implement` direct agents to read and follow `task-planning` and `task-implementation`                             | Runtime-owned planning, assignment, approval, evidence, review, and delivery stages with scoped next actions            |
| `clarify-decisions`, `write-product-specs`, `map-product-features`, and `extract-design-system` use workflow prose to drive their steps | Runtime definitions and transitions for `clarification`, `documentation`, `codebase-bootstrap`, and `design-extraction` |
| `workspace_workflow_get` and `sdd workflow` return definitions agents currently follow                                                  | Retain definition inspection/editing; stop using the returned prose as execution control                                |
| Skill catalog and installed `SKILL.md` documents                                                                                        | Retain reference access; use pinned assignment grants for runtime-managed retrieval                                     |

Verify existing ticket approvals, paused work, customized workflow definitions, and SQLite upgrades against the cutover candidate. The installed harnesses available for the pilot are Claude Code 2.1.181 and Codex CLI 0.178.0; these version probes do not establish hook compatibility. Simulated MCP response bytes are not an input-token benchmark.

## 6. Evaluation plan

Track:

- input tokens per task;
- relevant context ratio;
- permitted vs rejected workflow/policy actions;
- recovery success;
- evidence completeness;
- multi-agent execution success;
- acceptance-criterion completion.

No composite score should be invented; record raw measurements and scenario descriptions.

## 7. Confirmed decisions

1. CLI, MCP, and HTTP share one runtime API for managed execution. Ticket business logic stays in `ticket-service.mjs`.
2. SQLite remains the only execution store, accessed through repositories.
3. Claude Code and Codex support requires start/resume and runtime enforcement of managed SDD operations. Document hook limitations by harness version; do not claim enforcement of arbitrary harness tools.
4. Require approval before starting, candidate-bound Git and native test evidence before review, and human confirmation before delivery. Project policy determines whether build or CI evidence is also required.
5. Remove instruction-driven execution in this migration, not in a later deprecation cycle. Keep skills available as on-demand reference material and workflows as runtime definitions. Remove execution entry points only after their replacements pass parity, recovery, and compatibility checks. Run the baseline benchmark before removing the instruction-driven path.

## 8. Approval gate

The boundaries, incremental rebuild, and decisions in §7 are approved. Before removing instruction-driven entry points, review and approve the cutover inventory: entry points to remove, their runtime replacements, affected callers and existing workspaces, and rollback verification. Preserve the existing local-review gate before Git delivery.
