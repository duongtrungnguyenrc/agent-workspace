# SDD Space

[Tiếng Việt](README.vi.md)

**A local-first development workspace that turns AI-assisted coding into a persistent, reviewable, evidence-backed delivery process.**

SDD Space connects product intent, project knowledge, specifications, execution plans, coding agents, native tests, reviews, and Git delivery. Work is recorded in a workspace instead of being left inside a single model conversation, so an agent can recover the current task, approved scope, progress, and evidence across sessions.

> **SDD governs what should be built and the decisions around it. TDD proves that each behavioral change works. SDD Space connects both practices through a managed runtime and persistent project state.**

## The complete SDD + TDD lifecycle

SDD is the outer control loop: it captures intent, resolves context, creates a specification, obtains approval, and governs delivery. TDD is the inner engineering loop: it turns approved acceptance criteria into executable tests and drives implementation through Red, Green, and Refactor.

The diagram below shows how the lifecycle, human decisions, runtime checks, Git worktrees, and durable evidence fit together.

```mermaid
flowchart TB
    REQUEST([New request / issue / feature / feedback])

    subgraph INTAKE["1 · INTAKE — understand and anchor the work"]
        READ[Recover active run and inspect workspace state]
        DISCOVER[Search related tickets and knowledge; read scoped source code]
        SCOPE{Which scope should own this request?}
        CONFIRM[Human confirms: link existing Group / Feature, create Group, or standalone]
        INTAKE_ARTIFACT[Persist intake summary and source references]
    end

    subgraph SDD["2 · SDD — define and approve the change"]
        SPEC[Write the specification first]
        CONTRACT[Define scenarios, contracts, exceptions, and stable Acceptance Criteria IDs]
        PLAN[Create ordered plan: scope, dependencies, paths, Git revision, test cases, and evidence]
        CONFLICT{Unresolved knowledge or scope conflict?}
        CLARIFY[Ask the right person; record the answer and decision]
        VALIDATE[Validate plan and links to requirements and test inputs]
        APPROVAL{SDD review: approve this exact specification and plan revision?}
        SDD_ARTIFACT[Persist approved specification, plan revision, and source references]
    end

    subgraph TDD["3 · TDD — implement only the approved plan"]
        WORKTREE[Prepare task worktree from planned repository and Git revision]
        STEP[Select next approved plan step]
        BEHAVIOR{Does this step change observable behavior?}
        RED[RED · Write focused native test]
        RED_RUN[Run against pre-change snapshot]
        RED_OK{Does the expected assertion fail?}
        GREEN[GREEN · Make the smallest production change]
        GREEN_RUN[Run same case and relevant regressions]
        GREEN_OK{Do required tests pass?}
        REFACTOR[REFACTOR · Improve structure while preserving behavior]
        REFACTOR_RUN[Re-run focused tests]
        REFACTOR_OK{Is refactored code still green?}
        STEP_CHECK[Check step against its Acceptance Criteria]
        PROGRESS[Persist step status, test evidence, and Git checkpoints]
        MORE{More approved steps?}
        INTEGRATE[Integrate independent worktrees and validate write scope]
        FINAL[Run final native verification on integrated candidate]
        FINAL_OK{Does evidence match approved revision and exact candidate?}
        AGENT_REVIEW[Review integrated diff, architecture, rules, and acceptance coverage]
    end

    subgraph DELIVER["4 · DELIVER — review and publish the verified candidate"]
        HUMAN_REVIEW[Present verified candidate, diff, test results, and limitations]
        LOCAL_GATE{Local review gate}
        PUBLISH[Publish the same verified Git commit through configured provider]
        PR_GATE{Pull-request review gate}
        MERGE[Merge approved pull request]
        COMPLETE([Complete run and preserve delivery evidence])
    end

    STATE[(SQLite workspace state<br/>Tickets · revisions · knowledge links<br/>Workflow runs · artifacts · traces<br/>Assignments · verification · review · delivery)]

    REQUEST --> READ --> DISCOVER --> SCOPE
    SCOPE -->|Link existing scope| CONFIRM
    SCOPE -->|Create Group / standalone| CONFIRM
    CONFIRM --> INTAKE_ARTIFACT --> SPEC
    SPEC --> CONTRACT --> PLAN --> CONFLICT
    CONFLICT -->|Yes| CLARIFY --> SPEC
    CONFLICT -->|No| VALIDATE --> APPROVAL
    APPROVAL -->|Changes requested| SPEC
    APPROVAL -->|Approved or disabled by config| SDD_ARTIFACT --> WORKTREE

    WORKTREE --> STEP --> BEHAVIOR
    BEHAVIOR -->|Yes| RED --> RED_RUN --> RED_OK
    RED_OK -->|No — fix test or setup| RED
    RED_OK -->|Yes| GREEN --> GREEN_RUN --> GREEN_OK
    GREEN_OK -->|No| GREEN
    GREEN_OK -->|Yes| REFACTOR --> REFACTOR_RUN --> REFACTOR_OK
    REFACTOR_OK -->|No| GREEN
    REFACTOR_OK -->|Yes| STEP_CHECK
    BEHAVIOR -->|No — use appropriate check| STEP_CHECK
    STEP_CHECK --> PROGRESS --> MORE
    MORE -->|Yes| STEP
    MORE -->|No| INTEGRATE --> FINAL --> FINAL_OK
    FINAL_OK -->|No — reopen affected work| STEP
    FINAL_OK -->|Yes| AGENT_REVIEW --> HUMAN_REVIEW

    HUMAN_REVIEW --> LOCAL_GATE
    LOCAL_GATE -->|Rejected| STEP
    LOCAL_GATE -->|Approved or disabled by config| PUBLISH --> PR_GATE
    PR_GATE -->|Changes requested| STEP
    PR_GATE -->|Approved or disabled by config| MERGE --> COMPLETE

    READ -.-> STATE
    INTAKE_ARTIFACT -.-> STATE
    PLAN -.-> STATE
    PROGRESS -.-> STATE
    FINAL -.-> STATE
    COMPLETE -.-> STATE
```

**Approval gates are configurable.** A disabled gate is recorded as skipped by configuration; it is not a human approval. Material changes to the approved specification or plan return the work to SDD and require the applicable review again.

### How SDD and TDD fit together

| Concern | SDD responsibility | TDD responsibility |
| --- | --- | --- |
| Intent | Understand the problem and desired outcome | Does not decide product intent |
| Requirements | Define versioned requirements, scenarios, and decisions | Convert behavioral acceptance criteria into executable checks |
| Planning | Set boundaries, dependencies, repository revision, and implementation steps | Identify native cases, fixtures, and expected Red assertions |
| Implementation | Keep work within approved scope and record progress | Drive behavioral changes through Red → Green → Refactor |
| Verification | Require evidence for approved requirements and candidate | Prove behavior through actual native test execution |
| Change management | Revisit approval when scope or behavior materially changes | Re-establish valid Red evidence when test assumptions change |
| Delivery | Bind review and publication to the verified candidate | Preserve test evidence for that candidate |

**Acceptance Criteria are the contract between SDD and TDD.** Each behavioral criterion should map to one or more identifiable test cases. The execution plan defines when those cases are introduced and run; TDD supplies executable evidence; SDD keeps that evidence connected to the approved requirement and delivery candidate.

For managed native TDD, the verifier checks pinned test inputs against clean Red, Green, and final-candidate snapshots. A test setup error, skipped case, mismatched assertion, or failed runner is not a valid Red or Green result. Behavior-preserving refactoring should begin from a passing characterization baseline. Non-behavioral changes should use suitable observable checks rather than an artificial Red–Green cycle.

## Architecture

SDD Space keeps the coding-agent host, workspace interfaces, managed runtime, and project execution environment separate.

```mermaid
flowchart LR
    HUMAN[Developer / reviewer]
    AGENT[Coding agent host<br/>Claude Code · Codex · Copilot · Antigravity]

    subgraph ENTRY[Workspace entry points]
        UI[Local web UI]
        CLI[sdd CLI]
        HOOK[Native hook adapter]
        MCP[Workspace MCP over stdio]
    end

    subgraph CORE[Shared SDD Space services]
        API[HTTP API / Socket.IO]
        TICKET[Ticket and knowledge services]
        RUNTIME[Managed workflow runtime]
        POLICY[Phase tool guardrails and human gates]
    end

    DB[(Local SQLite database)]
    GIT[Project Git repositories and scoped worktrees]
    TESTS[Project-native test runners]
    PROVIDER[Configured delivery provider, e.g. GitHub]

    HUMAN --> UI --> API --> TICKET
    HUMAN --> CLI --> TICKET
    AGENT --> HOOK --> CLI --> RUNTIME
    AGENT --> MCP --> TICKET
    TICKET <--> RUNTIME
    RUNTIME --> POLICY
    TICKET <--> DB
    RUNTIME <--> DB
    RUNTIME --> GIT
    GIT --> TESTS
    RUNTIME --> PROVIDER
```

- **Web UI** provides the local board, ticket details, workflow and skill editors, reviews, and runtime visibility.
- **CLI** supports workspace administration, ticket operations, diagnostics, and native-hook dispatch.
- **Workspace MCP** exposes ticket and workflow tools to an agent over local stdio.
- **Native hooks** connect supported agent lifecycle and tool events to the CLI/runtime for context delivery and managed-operation preflight.
- **Managed runtime** tracks the active phase, checks phase-specific operations, validates transitions, and coordinates verification and delivery.
- **SQLite** is the durable workspace record. Source code, Git history, and native test files remain in the project repositories.

### Guidance and managed execution are different layers

These parts work together, but they are not interchangeable:

| Layer | Lives in | Responsibility |
| --- | --- | --- |
| Workspace instructions | `AGENTS.md`, `PROJECTS.md` | Shared rules, project boundaries, and routing |
| Skills | `.agents/skills/` | Reusable agent capabilities and focused reference material |
| Workflow definitions | `.agents/workflows/*.md` | Editable stages, branches, instructions, and workflow-specific gates |
| Managed workflow run | SQLite runtime state | Persisted Intake → SDD → TDD → Deliver phase, artifacts, transitions, and trace evidence |

A Markdown workflow explains how an agent should perform a task. A managed workflow run records and checks the lifecycle of a specific request. The runtime uses phase-specific tool allow-lists for managed operations; Markdown instructions alone are not the enforcement boundary.

## Managed execution model

A managed workflow run moves through four persisted phases. Each phase has its own tool surface and exit requirements; the runtime rejects a phase transition when the required artifact or evidence is missing, stale, or tied to a different revision.

```mermaid
flowchart LR
    I["INTAKE<br/>Recover run · search graph<br/>read scoped source"]
    S["SDD<br/>Confirm scope · resolve conflicts<br/>write spec and plan · review"]
    T["TDD<br/>Provision worktree · execute steps<br/>Red / Green / Refactor · verify"]
    D["DELIVER<br/>Local review · publish PR<br/>PR review · merge"]
    C([Completed])
    I -->|Intake summary and source refs| S
    S -->|Approved spec artifact and worktree| T
    T -->|TDD report for verified candidate| D
    D -->|Delivery report and merge evidence| C
    D -.->|Review rejected| T
    S -.->|Plan needs revision| S
```

| Phase | What the runtime expects | What is recorded before moving on |
| --- | --- | --- |
| **Intake** | Recover an active run or inspect workspace state, search current ticket knowledge, read scoped project source, and resolve the parent/scope decision when required | Intake summary with knowledge revisions and source references |
| **SDD** | Bind a task, confirm its parent scope, resolve knowledge conflicts, write the specification before the execution plan, validate the plan, and pass the configured SDD review | Specification artifact, approved ticket/knowledge revisions, plan steps, and provisioned worktree identity |
| **TDD** | Work in the provisioned ticket worktree, complete approved plan steps, run managed native test evidence, integrate prepared child work, and verify the candidate | TDD report and verification evidence pinned to the task revision and candidate commit |
| **Deliver** | Re-check the candidate, wait on enabled local and PR review gates, publish and merge through the configured provider | Delivery report, pull-request identity, merge result, and completion history |

A review rejection during Deliver returns the run to TDD for rework. It does not silently publish a different candidate. The runtime checks that the worktree still contains the verified commit before delivery operations proceed.

### Managed native TDD inputs

For a managed task that uses native TDD, declare the test contract in the approved execution plan before approval. The plan contains one fenced `sdd-tdd` block with the Acceptance Criterion ID, test-case ID, expected Red assertion ID, test paths, and (when required) the native runner command.

```sdd-tdd
{
  "criterionId": "AC-1",
  "testId": "inventory.limit.rejects-overflow",
  "expectedRedAssertion": "inventory.limit.exceeded",
  "testFiles": ["src/inventory/inventory.test.ts"],
  "command": ["/absolute/path/to/node", "./node_modules/.bin/vitest", "run", "src/inventory/inventory.test.ts"]
}
```

The review assignment runs the pinned test against clean Red, Green, and final-candidate Git snapshots. The verifier checks the selected case and expected assertion; missing or skipped cases, a mismatched assertion, runner failures, and inconsistent exit status block verification. Standalone replay is useful for diagnosis but does not unlock a managed ticket's review gate.

### Parallel implementation

Independent plan steps can be executed concurrently when their dependencies and write scopes do not overlap. SDD Space prepares isolated worktrees and step-specific context, then validates each worker's commit before integrating it into the ticket worktree.

```mermaid
flowchart TB
    PLAN[Approved plan with dependencies, Acceptance Criteria, and write scopes]
    READY[Select ready independent steps]
    subgraph WAVE[Isolated worker wave — up to four workers]
        A[Worker A<br/>Worktree A]
        B[Worker B<br/>Worktree B]
        C[Worker C<br/>Worktree C]
        D[Worker D<br/>Worktree D]
    end
    CHECK[Validate clean commits and each write scope]
    INTEGRATE[Integrate accepted commits into ticket worktree]
    FINAL[Run final native TDD and verification on integrated candidate]
    PLAN --> READY
    READY --> A
    READY --> B
    READY --> C
    READY --> D
    A --> CHECK
    B --> CHECK
    C --> CHECK
    D --> CHECK
    CHECK --> INTEGRATE --> FINAL
```

The coordinator owns shared contracts, dependencies, progress, integration, final verification, and delivery gates. A worker's successful local result is not, by itself, evidence that the integrated candidate is complete.

### Managed workflow runs and ticket-only work

SDD Space supports both a four-phase managed workflow run and ticket-oriented execution:

- **Managed workflow run:** the runtime persists the phase (`intake`, `sdd`, `tdd`, `deliver`, `completed`), revision, phase artifacts, gates, and execution trace. Use it when the agent should follow the complete lifecycle from a new request through delivery.
- **Ticket-only execution:** work starts from an existing Group, Feature, or Task and follows the ticket's assigned Markdown workflow, such as `task-planning` and `task-implementation`. Ticket revisions, approvals, progress, verification, and local review are still recorded, but this is not represented as a new four-phase run.

Use the mode appropriate to the work. Do not infer a managed workflow run merely because a ticket or Markdown workflow exists.

## What is persisted?

SDD Space keeps the context needed to understand why a change was made and whether the delivered candidate is the one that was reviewed.

| Data area | Examples |
| --- | --- |
| Tickets and revisions | Groups, Features, Tasks, Requirements, Decisions, Evidence, specifications, plans, questions, feedback, status history |
| Knowledge and provenance | Linked knowledge revisions, source references, evidence, conflict assessments |
| Execution state | Workflow run ID, current phase, revision, active artifact, assignments, checkpoints, step progress |
| Verification | Native test identities, Red/Green/Refactor results, Git snapshots, verification records, candidate commit |
| Delivery | Local review decisions, pull-request identity, merge result, pipeline metadata, delivery history |
| Runtime trace | Managed hook decisions and workspace MCP calls for operational inspection |

Workflow runs persist phase artifacts such as an intake summary, specification artifact, TDD report, and delivery report. Artifacts carry content hashes and source references; phase transitions are recorded with revisions and receipts. Resuming work is therefore a data-retrieval problem rather than a reconstruction of the previous conversation.

## Core ticket model

A common product hierarchy looks like this:

```text
Group
└── Feature
    ├── Requirement
    ├── Decision
    └── Task
        ├── Specification and approved execution plan
        ├── Acceptance Criteria and native test references
        ├── Progress and implementation evidence
        ├── Verification and review
        └── Git commit, pull request, and delivery history
```

An **Evidence** ticket can be linked under a Feature, Task, Requirement, or Decision. A Task is the usual approval and implementation unit. Existing tickets can be searched and reused rather than creating a disconnected record for every request.

## Why SDD Space?

### Durable context instead of conversation-only memory

Requirements, decisions, plans, progress, and evidence live in the workspace. An agent can resume from the current ticket and runtime checkpoint instead of relying on a previous chat transcript.

### Human authority over consequential decisions

Agents can explore, propose, implement, and verify. People retain authority over scope choices, configured approval gates, and review decisions. Approval is connected to a specific revision and delivery review to a specific candidate.

### Evidence instead of checklist claims

A completed plan step is not proof that software works. SDD Space records actual test outcomes, Git snapshots, verification, and review evidence against the task.

### Multi-agent work with controlled integration

Independent plan steps can be assigned to separate agents in isolated worktrees with defined write scopes and acceptance criteria. The coordinator integrates the results and runs final verification against the integrated candidate. Parallel work is not complete merely because each worker finished locally.

## Installation

### Requirements

- Node.js 22.5 or newer.
- Git.
- pnpm (recommended) or npm.
- A coding agent such as Claude Code or Codex (optional).

### 1. Clone the release repository

Use the compiled release repository. It contains the CLI, web UI, integrations, skills, and workflows; a source build is not required.

```bash
git clone https://github.com/duongtrungnguyenrc/agent-workspace-release.git sdd-space
cd sdd-space
```

Keep the `.git` directory if you want to apply future workspace updates.

### 2. Install production dependencies

```bash
pnpm install --prod
```

Or:

```bash
npm install --omit=dev
```

### 3. Start SDD Space

```bash
pnpm start
```

Open [http://127.0.0.1:8765](http://127.0.0.1:8765). The local SQLite database is created on first startup.

### 4. Inspect workspace configuration

Startup creates `sdd.workspace.json` when it does not exist. Inspect the configured Git roots and approval settings with:

```bash
sdd config --json
```

The `sources` field identifies project Git roots. The `approvals` object controls the SDD review, local review, and pull-request review gates. Configure a delivery provider before using managed PR publication.

## Connect an AI coding agent

The agent host still provides the model, tool execution, and its own permission or sandbox controls. SDD Space adds workspace tools and managed lifecycle checks.

From the release directory, expose the CLI and MCP executables:

```bash
npm link
command -v sdd
command -v sdd-mcp
```

Run the agent from the intended SDD workspace and make sure the agent process, CLI, MCP server, and local UI use the same workspace and database:

```bash
export SDD_WORKSPACE="$PWD"
export SDD_AGENT_WORKFLOW=work
# Optional when using a non-default database:
export SDD_DB="$PWD/.sdd-space/workspace.sqlite"
```

Add a local stdio MCP server named **`sdd_workspace`** with command `sdd-mcp` and argument `--workspace`. For example:

```json
{
  "mcpServers": {
    "sdd_workspace": {
      "command": "sdd-mcp",
      "args": ["--workspace"]
    }
  }
}
```

Keep the server name `sdd_workspace`; native hook integrations use it to identify workspace MCP calls.

### Set up hooks and subagents

Run one command from the workspace root for your harness. Use `pnpm sdd` in the development checkout or `sdd` with the installed release.

```bash
sdd setup --harness codex
sdd setup --harness claude-code
sdd setup --harness copilot
sdd setup --harness antigravity
```

Each command registers the hooks, planner, implementer and their skills in the workspace. Rerunning it reports `changed: false` when all files match. Keep one SDD hook registration per harness. Disable the runtime plugin before switching to workspace setup. Start a fresh session and complete any trust prompts. Configure MCP separately.

### Claude Code

The workspace uses `.claude/settings.local.json`, `.claude/agents/` and `.claude/skills/`. Delegate to `sdd-planner` or `sdd-tdd-worker` through the Agent tool. [Claude Code subagents](https://code.claude.com/docs/en/sub-agents#preload-skills-into-subagents)

```bash
claude mcp add --scope local sdd_workspace -- sdd-mcp --workspace
```

### Codex CLI

The workspace uses `.codex/hooks.json`, `.codex/agents/` and `.agents/skills/`. Delegate to `sdd_planner` or `sdd_tdd_worker`. [Codex subagents](https://learn.chatgpt.com/docs/agent-configuration/subagents)

Merge the MCP server into `.codex/config.toml` without replacing existing settings:

```toml
[mcp_servers.sdd_workspace]
command = "sdd-mcp"
args = ["--workspace"]
env_vars = ["SDD_WORKSPACE", "SDD_DB", "SDD_AGENT_WORKFLOW", "SDD_AGENT_TICKET_ID", "SDD_ASSIGNMENT_TOKEN"]
```

### GitHub Copilot CLI

The workspace uses `.github/hooks/sdd-space.json`, `.github/agents/` and `.agents/skills/`. Check `sdd-planner` and `sdd-tdd-worker` in `/agent` and configure the MCP server through `/mcp`. [Copilot CLI hooks](https://docs.github.com/en/copilot/how-tos/copilot-cli/customize-copilot/use-hooks) · [Custom agents](https://docs.github.com/en/copilot/how-tos/copilot-cli/customize-copilot/create-custom-agents-for-cli)

### Google Antigravity

The workspace uses `.agents/hooks.json`, `.agents/agents/` and `.agents/skills/`. Add the MCP server to `.agents/mcp_config.json`. Delegate to `sdd-planner` or `sdd-tdd-worker`. [Antigravity custom subagents](https://antigravity.google/docs/subagents/)

### Plugin setup

For plugin sessions, use the built release. The Claude Code plugin uses the `sdd-space-runtime:` prefix for both roles. For Copilot CLI, launch with `copilot --plugin-dir <release>/integrations/copilot/runtime`. For VS Code, use **Agent Customizations → Install a plugin from source**. [Plugin reference](https://docs.github.com/en/copilot/reference/copilot-cli-reference/cli-plugin-reference)

### Delegate SDD planning and TDD implementation

Claude Code and Antigravity preload skills through the native `skills` field. Codex and Copilot CLI discover the installed skills and use the role profile's references to load them from their `SKILL.md` files. For an explicit prompt mention, use `$skill-name` in Codex or `/skill-name` in Copilot CLI. Pass the SDD workspace root so subagents can resolve references from a prepared checkout. [Codex skills](https://developers.openai.com/codex/skills) · [Copilot CLI skills](https://docs.github.com/en/copilot/how-tos/copilot-cli/customize-copilot/add-skills)

In SDD, give the planner confirmed requirements, pinned source context, project rules and the ticket template. It uses `task-understanding` to reconcile evidence, `spec-driven-development` to write plans and the design section of `test-driven-development` to specify cases. It returns a read-only proposal for the specification, scoped task plans and integrated checks. The coordinator saves and validates the proposal and follows the SDD approval gate.

After the gate, use `task-execution` and its [parallel execution guide](.agents/skills/task-execution/references/parallel-execution.md) to coordinate the work. Call `workflow_parallel_prepare` for native delegation. Give each implementer one returned task, the workspace root and the scoped project rules. The implementer uses the execution section of Test-Driven Development. Give it access to the prepared checkout for all task operations. Host worktree creation would target a different checkout.

The worker returns the step ID, final commit and Red/Green commits. The coordinator submits these to `workflow_parallel_integrate` with the current run revision. SDD Space checks the write scope and replays the native evidence before integration.

In work mode, managed hooks check edits and local checkpoint commits against the current prepared child assignment. Use the assigned checkout and branch, and stage only files within the task’s write scope. If native dispatch is unavailable, use `workflow_parallel_execute` with the configured worker command or its sequential assignment path.

To remove the Codex or Antigravity workspace hooks, run `sdd agent-hooks uninstall --harness <harness>`. To remove their roles, run `sdd agent-subagents uninstall --harness codex` or `sdd agent-subagents uninstall --harness antigravity` from the same workspace. It removes matching role definitions and leaves the shared skills available. For Claude Code and Copilot CLI, remove the workspace roles and SDD hook entries listed in the setup output. For plugin sessions, remove the plugin registration or launch without it.

See [setup-sdd-runtime](.agents/skills/setup-sdd-runtime/SKILL.md) for setup and troubleshooting, and the [managed workflow guide](.agents/skills/use-sdd-space/references/tickets.md#workflow-run) for day-to-day execution.

## Use SDD Space with an existing project

You do not need to move source code into the release repository. Point SDD Space at the project workspace and include its Git root in `sdd.workspace.json`:

```bash
export SDD_WORKSPACE="/absolute/path/to/your-project"
export SDD_DB="/absolute/path/to/your-project/.sdd-space/workspace.sqlite"
```

The project keeps its own source code, Git history, tests, and build commands. SDD Space stores workspace state separately.

## CLI quick reference

Run commands from the workspace root:

```bash
sdd --help
sdd ticket --help
sdd workflows
sdd skills
```

Common ticket operations:

```bash
sdd ticket list
sdd ticket get <ticket-id> --json
sdd ticket create --type task --title "Add status filter"
sdd ticket update <ticket-id> --specification @specification.md --execution-plan @plan.md
sdd ticket approve <ticket-id> --actor user
sdd ticket start <ticket-id>
```

For the full command surface, use `sdd ticket --help`. For runtime-managed work, prefer the active hook checkpoint and Workspace MCP tools rather than manually recreating execution context.

## Delivery configuration

Managed delivery uses the verified candidate from the ticket worktree. The workspace can call a provider command configured in `sdd.workspace.json`. The bundled GitHub adapter is available at `cli/github-delivery.mjs` and can use an authenticated GitHub CLI.

Example configuration shape:

```json
{
  "version": 1,
  "sources": ["src"],
  "approvals": {
    "sdd_review": true,
    "local_review": true,
    "pr_review": true
  },
  "delivery": {
    "command": [
      "node",
      "/absolute/path/to/sdd-space/cli/github-delivery.mjs",
      "owner/repository",
      "main",
      "origin"
    ]
  }
}
```

Use a separate task for each Git root. Review the configured approval policy before starting work. A disabled gate is explicitly marked as skipped by configuration.

## Security and enforcement boundaries

SDD Space is local-first:

- The application binds to loopback by default. LAN access requires explicit configuration and authentication.
- Connector credentials are encrypted before persistence.
- The workspace database and encryption key should be backed up separately.
- Runtime logs can contain full tool responses, ticket content, or echoed prompts. Restrict access to the workspace and its backups.
- Keep assignment tokens in the agent process environment. Do not put them in prompts, source control, or shared configuration files.

**SDD Space is not a general-purpose process or filesystem sandbox.** Native hooks can only observe or preflight events exposed by the relevant agent host. Direct shell wrappers, arbitrary scripts, external editors, or tools outside the integration can escape hook observation. The managed runtime rechecks supported SDD operations, but it does not replace the host's permission model or isolation for arbitrary filesystem, process, and network access. Use the coding-agent host's own sandbox and approval settings.

The project-native test runner and SDD verifier provide evidence for selected tests and the pinned candidate. They do not replace the project's full regression suite, CI pipeline, security scanning, or manual product validation.

## Runtime context and observability

Native hooks and Workspace MCP have complementary roles:

- Hooks deliver or refresh the context for the current session/assignment and preflight supported managed actions.
- Workspace MCP provides the ticket, knowledge, workflow, and assignment tools used by the agent.
- The runtime checks the current phase, assignment, revision, and policy before allowing supported managed operations, then records checkpoints and traces in SQLite.

When an agent resumes, it should continue from the active task/run checkpoint and request only missing or stale context. Explicit assignments use a ticket ID and assignment token supplied through the agent process environment; keep the token out of prompts, source control, and shared settings. Restart an agent session when a skill is added, removed, or renamed because the host may have loaded the skill roster at session start.

The **Runtime** page (`/runtime`) shows recent managed hook decisions and Workspace MCP ticket calls. Treat these logs as operational diagnostics, not as proof that an action completed: verify the resulting ticket evidence, test report, or Git candidate separately. Logs may contain full tool responses, ticket content, or echoed prompts.

## Further reading

- [Workspace instructions](AGENTS.md)
- [Task planning workflow](.agents/workflows/task-planning.md)
- [Task implementation workflow](.agents/workflows/task-implementation.md)
- [Ticket and managed execution reference](.agents/skills/use-sdd-space/references/tickets.md)
- [Runtime setup and troubleshooting](.agents/skills/setup-sdd-runtime/SKILL.md)
- [Agent integrations](integrations/)

## Design principles

1. **Specification before implementation:** agree on behavior and constraints before coding.
2. **Approval before managed execution:** start from an approved specification and plan.
3. **Tests trace back to acceptance criteria:** make behavioral intent observable.
4. **Red before Green:** prove that a test detects the missing behavior.
5. **Refactor while green:** improve structure without losing verified behavior.
6. **Evidence over assertions:** preserve actual outcomes and candidate identity.
7. **Review the exact candidate:** approval must match the verified commit or pull request.
8. **Persist state outside the conversation:** use the workspace as the durable execution record.
9. **Humans own consequential decisions:** agents execute within the approved boundaries.

**SDD Space brings requirements, implementation, tests, and delivery into one continuous lifecycle — with persistent context, explicit gates, and evidence tied to the code being delivered.**
