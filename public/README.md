# SDD Space

[Tiếng Việt](README.vi.md)

**A specification-driven development workspace that connects human decisions, AI coding agents, and test-driven implementation into one verifiable software delivery lifecycle.**

SDD Space provides a persistent control plane for software development with AI coding agents.

It connects product requirements, technical decisions, implementation plans, code changes, automated tests, reviews, and delivery evidence in one traceable lifecycle.

Instead of treating an AI coding session as an isolated conversation, SDD Space gives every task a durable context and execution history. Agents can retrieve previous decisions, understand the approved scope, execute work, record progress, and resume from persisted state across sessions.

**SDD defines what should be built and governs the development lifecycle. TDD ensures that each behavioral change is implemented and verified through executable tests.**

---

## One integrated development lifecycle

SDD and TDD are complementary practices operating at different levels.

- **SDD — the outer lifecycle:** manages intent, requirements, decisions, specifications, approval, execution, verification, review, and delivery.
- **TDD — the inner engineering loop:** turns approved acceptance criteria into executable tests and incrementally implements the behavior through Red, Green, and Refactor.

The following diagram shows how both practices work together, including human decision gates, agent execution, persisted evidence, and feedback loops.

```mermaid
flowchart TB
    START(["New request / issue / feature / feedback"])

    subgraph SDD1["SDD · 1. DISCOVERY AND CONTEXT"]
        INTAKE["Capture request and source evidence"]
        FEATURE["Identify or create feature context"]
        RETRIEVE["Retrieve existing requirements, decisions, history and project knowledge"]
        INSPECT["Explore current codebase, architecture, constraints and native tests"]
        GAP{"Missing context, ambiguity or conflict?"}
        CLARIFY["Ask targeted questions and record answers as evidence"]
        DECIDE["Record confirmed decisions and versioned requirements"]
    end

    subgraph SDD2["SDD · 2. SPECIFICATION AND APPROVAL"]
        SPEC["Write versioned specification"]
        AC["Define observable, independently verifiable Acceptance Criteria"]
        PLAN["Create implementation plan and identify dependencies"]
        TESTPLAN["Map each behavioral AC to native test cases, fixtures and expected outcomes"]
        APPROVAL{"Human approves this exact specification and plan revision?"}
        REVISE["Revise scope, requirements or plan"]
    end

    subgraph SDD3["SDD · 3. CONTROLLED IMPLEMENTATION"]
        PREPARE["Prepare checkout / worktree and establish baseline"]
        STEP["Select next approved implementation step"]
        CHANGE{"Does this step change observable behavior?"}

        subgraph TDD["TDD · INNER RED → GREEN → REFACTOR LOOP"]
            RED["RED · Write a focused native test"]
            RUNRED["Run test against pre-change behavior"]
            REDOK{"Expected assertion fails?"}
            REDFIX["Fix test, fixture or setup; establish a valid Red result"]
            GREEN["GREEN · Implement the smallest production change"]
            RUNGREEN["Run the same test and relevant regressions"]
            GREENOK{"All required tests pass?"}
            GREENFIX["Correct implementation and rerun tests"]
            REFACTOR["REFACTOR · Improve structure without changing behavior"]
            RUNREFACTOR["Rerun focused tests after refactoring"]
            REFACTOROK{"Still green?"}
            REFACTORFIX["Correct refactoring regression"]
        end

        NONBEHAVIOR["Make scoped non-behavioral change"]
        STEPVERIFY["Verify step against its acceptance criteria"]
        PROGRESS["Persist step status, test results, Git checkpoints and evidence"]
        MORE{"More approved steps?"}
        SCOPECHANGE{"Does new information require changing approved scope or behavior?"}
    end

    subgraph SDD4["SDD · 4. INTEGRATION AND VERIFICATION"]
        INTEGRATE["Integrate all implementation work"]
        CANDIDATE["Create final candidate Git snapshot"]
        REGRESSION["Run acceptance tests, regression suites, typecheck, lint, build and applicable smoke checks"]
        TDDCHECK["Validate Red / Green / Refactor evidence and test identity against the final candidate"]
        VERIFY{"All required checks pass and evidence matches the candidate?"}
        FIX["Record failures and reopen affected implementation steps"]
        AGENTREVIEW["Agent review · inspect full diff, architecture, rules, acceptance coverage and evidence"]
        FINDINGS{"Blocking findings?"}
        REVIEWFIX["Fix in-scope findings and repeat verification"]
    end

    subgraph SDD5["SDD · 5. HUMAN REVIEW AND DELIVERY"]
        REQUESTREVIEW["Request human review with exact candidate, diff, results and limitations"]
        HUMAN{"Human review decision"}
        FEEDBACK["Record review feedback and requested changes"]
        CONFIRM["Confirm review of the verified candidate"]
        MATCH{"Approved revision and reviewed Git candidate still match?"}
        COMMIT["Commit reviewed changes"]
        DELIVER["Push branch / create PR / record pipeline"]
        CLOSE["Close task and preserve delivery evidence"]
    end

    subgraph STATE["PERSISTENT WORKSPACE STATE · AVAILABLE ACROSS SESSIONS AND AGENTS"]
        KNOWLEDGE[("Requirements · Decisions · Evidence · Provenance · Revisions")]
        EXECUTION[("Task · Approved plan · Step progress · Blockers")]
        ENGINEERING[("Test cases · Red/Green evidence · Git snapshots · Verification")]
        DELIVERY[("Review · Commits · PR · Pipeline · Delivery history")]
    end

    START --> INTAKE
    INTAKE --> FEATURE --> RETRIEVE --> INSPECT --> GAP
    GAP -->|Yes| CLARIFY --> DECIDE
    GAP -->|No| DECIDE
    DECIDE --> SPEC --> AC --> PLAN --> TESTPLAN --> APPROVAL

    APPROVAL -->|Changes requested| REVISE --> SPEC
    APPROVAL -->|Approved| PREPARE

    PREPARE --> STEP --> CHANGE
    CHANGE -->|Yes| RED
    RED --> RUNRED --> REDOK
    REDOK -->|No| REDFIX --> RUNRED
    REDOK -->|Yes| GREEN
    GREEN --> RUNGREEN --> GREENOK
    GREENOK -->|No| GREENFIX --> RUNGREEN
    GREENOK -->|Yes| REFACTOR
    REFACTOR --> RUNREFACTOR --> REFACTOROK
    REFACTOROK -->|No| REFACTORFIX --> RUNREFACTOR
    REFACTOROK -->|Yes| STEPVERIFY

    CHANGE -->|No| NONBEHAVIOR --> STEPVERIFY
    STEPVERIFY --> PROGRESS --> MORE
    MORE -->|Yes| STEP
    MORE -->|No| INTEGRATE

    INTEGRATE --> CANDIDATE --> REGRESSION --> TDDCHECK --> VERIFY
    VERIFY -->|No| FIX --> STEP
    VERIFY -->|Yes| AGENTREVIEW --> FINDINGS
    FINDINGS -->|Yes, within approved scope| REVIEWFIX --> INTEGRATE
    FINDINGS -->|No blocking findings| REQUESTREVIEW

    REQUESTREVIEW --> HUMAN
    HUMAN -->|Changes requested| FEEDBACK --> STEP
    HUMAN -->|Scope or behavior decision needed| CLARIFY
    HUMAN -->|Confirmed| CONFIRM --> MATCH
    MATCH -->|No · revision or candidate changed| APPROVAL
    MATCH -->|Yes| COMMIT --> DELIVER --> CLOSE

    PLAN -->|Material plan change| REVISE
    SCOPECHANGE -.->|Yes| REVISE
    SCOPECHANGE -.->|No| STEP

    KNOWLEDGE -.-> RETRIEVE
    DECIDE -.-> KNOWLEDGE
    SPEC -.-> KNOWLEDGE
    PROGRESS -.-> EXECUTION
    RED -.-> ENGINEERING
    GREEN -.-> ENGINEERING
    REFACTOR -.-> ENGINEERING
    VERIFY -.-> ENGINEERING
    CLOSE -.-> DELIVERY
```

### How SDD and TDD work together

| Concern | SDD responsibility | TDD responsibility |
|---|---|---|
| Intent | Capture the user's problem and expected outcome | Not responsible for defining product intent |
| Requirements | Define versioned requirements and decisions | Translate behavioral acceptance criteria into executable checks |
| Planning | Define scope, dependencies and implementation steps | Identify test cases, fixtures and expected failures |
| Implementation | Govern approved scope and progress | Drive each behavioral change through Red → Green → Refactor |
| Verification | Require evidence for all acceptance criteria | Prove expected behavior through actual test execution |
| Change management | Re-approve material specification or plan changes | Re-establish Red when test inputs or behavior assumptions change |
| Review | Bind human review to the exact approved revision and Git candidate | Ensure the reviewed candidate retains valid test evidence |
| Delivery | Preserve commit, PR and pipeline history | Provide behavioral evidence supporting the delivered implementation |

**The key relationship:** Acceptance Criteria are the contract between SDD and TDD.

Each behavioral Acceptance Criterion should have one or more identifiable test cases. The implementation plan defines when those cases are developed and executed. TDD produces evidence that the behavior works. SDD ensures that the evidence belongs to the correct requirement, approved revision, and final delivery candidate.

TDD does not replace integration testing, security checks, static analysis, manual UX validation, or other forms of verification. Non-behavioral changes should use appropriate observable checks rather than artificial Red–Green cycles.

For behavior-preserving refactoring, establish a passing characterization-test baseline before changing implementation, then verify the same behavior afterward.

---

## Why SDD Space?

### 1. Durable context instead of conversation-only memory

AI agents frequently lose context across sessions, model changes, and delegated tasks.

SDD Space stores the information needed to continue work:

- Requirements and their revision history.
- Decisions, answers, and original source evidence.
- Relationships between features, requirements, decisions, and tasks.
- Approved specifications and execution plans.
- Implementation progress, blockers, and review feedback.
- Test results, Git snapshots, commits, pull requests, and pipelines.

An agent can resume work by retrieving the current task and its related context rather than relying on a previous conversation.

### 2. Human-controlled decisions and approvals

Agents can explore, propose, implement, and verify. Humans retain authority over consequential decisions.

Approval is tied to a specific task revision. If the approved specification or plan changes materially, approval must be obtained again.

Human review is also a delivery gate. A verified candidate is presented with its diff, test results, and known limitations. Committing or delivering requires confirmation of the reviewed candidate.

### 3. Evidence-based implementation

A completed checklist is not proof that software works.

SDD Space connects implementation to observable evidence:

- Stable Acceptance Criteria identifiers.
- Native test case identities.
- Actual Red and Green execution results.
- Refactoring and regression results.
- Exact Git snapshots and candidate commits.
- Verification and review records.

The same evidence can be inspected by a different agent or a human reviewer.

### 4. Multi-session and multi-agent continuity

Work can be divided into independently executable steps when dependencies permit.

Each agent receives a defined scope, approved contracts, acceptance criteria, checkout, and verification expectations. The coordinating agent remains responsible for integration, shared interfaces, progress, final verification, and delivery gates.

Independent work is not considered complete until the integrated candidate passes the required checks.

---

## Core concepts

| Concept | Purpose |
|---|---|
| Workspace | The project environment containing agent instructions, workflows, skills, and persistent data |
| Group | A coherent product capability or related work theme |
| Feature | A use case or product behavior within a group |
| Requirement | A versioned statement of expected product behavior |
| Decision | A recorded and traceable resolution of an important question |
| Task | The approval and implementation unit |
| Evidence | Source material, Q&A, review, or verification information supporting work |
| Acceptance Criteria | Observable conditions that define when a requirement is satisfied |
| Execution Plan | Ordered, monitorable implementation steps |
| TDD Cycle | The Red–Green–Refactor sequence for a behavioral change |
| Verification | Evidence that the candidate satisfies its approved requirements |
| Delivery | The reviewed commit, pull request, pipeline, and completion history |

A typical product hierarchy is:

```text
Group
  └── Feature
        ├── Requirement
        ├── Decision
        └── Task
              ├── Approved specification
              ├── Execution plan
              ├── TDD cycles
              ├── Verification evidence
              ├── Review
              └── Delivery
```

---

## Installation

### Requirements

- Node.js 22.5 or newer.
- pnpm (recommended) or npm.
- Git.
- A coding agent such as Claude Code or Codex (optional, but recommended).

### 1. Clone the release

Use the release repository, not the development repository. The release already includes the compiled CLI, web UI, and agent integrations; no source build is needed.

```bash
git clone <repository-url> sdd-space
cd sdd-space
```

Keep the `.git` directory if you intend to receive future updates.

### 2. Install production dependencies

```bash
pnpm install --prod
```

Alternatively:

```bash
npm install --omit=dev
```

### 3. Start SDD Space

```bash
pnpm start
```

Open:

```text
http://127.0.0.1:8765
```

The local SQLite database is created automatically on first startup.

### 4. Optional: Seed example tickets

```bash
pnpm sdd ticket seed
```

---

## Connect an AI coding agent

MCP gives the agent access to workspace tools. Native hooks connect agent sessions to the runtime; the runtime owns workflow checks and stores execution state in SQLite.

After installing production dependencies, link the release's executables from the release directory:

```bash
npm link
command -v sdd
command -v sdd-mcp
```

The npm global bin directory must be on the agent's `PATH`. Run the following setup from the directory you use as the SDD workspace. If that is a separate project, use the absolute path to your **release clone** for the marketplace.

### Claude Code

```bash
claude plugin marketplace add /absolute/path/to/sdd-space/integrations/claude-code --scope local
claude plugin install sdd-space-runtime@sdd-space-local --scope local
claude mcp add --scope local sdd_workspace -- sdd-mcp --workspace
```

### Codex CLI

```bash
sdd agent-hooks install --harness codex
```

Trust the workspace and review the SDD definitions in `/hooks`. Installation does not grant hook trust or change global Codex settings. Merge this MCP entry into `.codex/config.toml` without overwriting existing settings:

```toml
[mcp_servers.sdd_workspace]
command = "sdd-mcp"
args = ["--workspace"]
env_vars = ["SDD_WORKSPACE", "SDD_DB", "SDD_AGENT_WORKFLOW", "SDD_AGENT_TICKET_ID", "SDD_ASSIGNMENT_TOKEN"]
```

### Start with graph and specification

Launch the agent with `SDD_WORKSPACE` pointing at the workspace and `SDD_AGENT_WORKFLOW=work`. The prompt hook resolves an explicit `SDD-<id>` or presents possible matches from the ticket graph. Confirm ambiguous matches instead of automatically creating a duplicate. When nothing matches, create a draft task before drafting its spec.

Use `ticket_planning_context` with a tracked source or test path to record graph and source context. A runtime work ticket requires current context before editing its spec or plan. Reload context for the new revision after editing, then request human approval. Use `SDD_AGENT_WORKFLOW=read-only` for Q&A without work intake. These gates apply to SDD ticket operations, not arbitrary shell commands or file edits.

### Start or resume a managed session

Keep the MCP server name `sdd_workspace` so the hook matchers recognize its tools. After plan approval, the local coordinator issues an assignment. Replace `42`, the query, and the tracked file with values for the assigned task:

```bash
export SDD_WORKSPACE="/absolute/path/to/workspace"
sdd ticket agent-assign 42 --role implementation --query "inventory limit" --path src/inventory.ts --json
```

Launch the agent from the workspace or its assigned checkout. In the agent process environment, set `SDD_WORKSPACE` to the same path, `SDD_AGENT_TICKET_ID` to the numeric ticket ID, and `SDD_ASSIGNMENT_TOKEN` to the returned `assignment_token`. Set `SDD_DB` if the workspace uses a custom database. Keep the token out of prompts, source control, and agent settings; local MCP supplies it from the process environment.

Without an assignment or explicit workflow mode, ordinary MCP tools remain available and hooks stay inactive. Hooks track session and subagent lifecycle and observe selected MCP start and review calls. Post-tool observations do not prove success; the runtime still checks managed actions when hooks do not run. Forced exit may omit the session-end event without deleting the stored checkpoint.

For a runtime work ticket, configure `tdd` in the checkout's `.sdd-agent-policy.json` (`version: 1`) before issuing the assignment. It pins `criterionId`, `testId`, `expectedRedAssertion`, and `testFiles`; list the test, fixtures, configuration and structured reporter inputs needed to reproduce the result. The review assignment's `--command` must use an absolute executable and the arguments for the native runner that emits the structured case report. A local coordinator should review these inputs before assignment.

Resume context after a stage change or after completing a plan step. After implementation, resume the review assignment on the clean candidate. Create an input JSON with `red` and `green` set to absolute paths of the two clean Git snapshots. With the review assignment's ticket ID and token in the environment, run:

```bash
sdd tdd-check --ticket 42 --input /absolute/path/to/snapshots.json
```

The runtime executes the pinned test on Red, Green and the assigned final candidate. Only the runtime's own result can unlock verification and review for that approved execution and candidate. A standalone `tdd-check` does not unlock the managed gate.

To disconnect, run `claude plugin uninstall sdd-space-runtime@sdd-space-local --scope local` or `sdd agent-hooks uninstall --harness codex` from the workspace. Remove the MCP entry separately if no longer needed.

### Install agent skills

SDD Space stores reusable skills under:

```text
.agents/skills/
```

The Skills page helps connect selected skills to supported agent hosts, including Claude Code and Codex.

---

## Project layouts

SDD Space supports two common arrangements.

### Use SDD Space as the workspace

```text
sdd-space/
├── .agents/
│   ├── workflows/
│   └── skills/
├── .sdd-space/
│   └── workspace.sqlite
├── cli/
├── assets/
└── source/
```

This is suitable for a new project or an initial evaluation.

### Use an existing project as the workspace

Copy the agent configuration into the project:

```bash
cd /path/to/your-project

cp -R /path/to/sdd-space/.agents .
cp /path/to/sdd-space/AGENTS.md .
```

Run the SDD Space CLI from the project:

```bash
node /path/to/sdd-space/cli/sdd.mjs serve
```

The project's code, instructions, and native tests remain in their original repository. Workspace state is stored under `.sdd-space/`.

---

## CLI quick reference

Run commands from the workspace root.

```bash
pnpm sdd --help
pnpm sdd ticket --help
```

### Tickets and context

```bash
pnpm sdd ticket list
pnpm sdd ticket get <ticket-id> --json
pnpm sdd ticket brief <ticket-id> --json
pnpm sdd ticket smart-search "<query>" --json
pnpm sdd ticket events <ticket-id>
```

### Planning and progress

```bash
pnpm sdd ticket create --title "<title>"
pnpm sdd ticket update <ticket-id>
pnpm sdd ticket approve <ticket-id>
pnpm sdd ticket progress <ticket-id> --percent 50 --note "<progress>"
pnpm sdd ticket hold <ticket-id>
```

### Review and delivery

```bash
pnpm sdd ticket local-review <ticket-id>
pnpm sdd ticket add-commit <ticket-id> --commit-hash <sha>
pnpm sdd ticket pr <ticket-id>
pnpm sdd ticket pipeline <ticket-id>
pnpm sdd ticket close <ticket-id>
```

### TDD verification

For a managed standalone TDD check:

```bash
pnpm sdd tdd-check --root <final-checkout> --input <execution.json>
```

The command validates actual test execution and the required Red/Green evidence against the specified Git snapshots. It is not a substitute for running the project's complete regression suite.

---

## Data and security

SDD Space is local-first.

- SQLite stores workspace tickets, revisions, activity, and configuration.
- The application binds to loopback by default.
- LAN access requires explicit configuration and authentication.
- Connector credentials are encrypted before persistence.
- The workspace database and encryption key should be backed up separately.

The workspace database is the durable record of development context and execution history. It is not a replacement for the project's Git repository.

Keep source code, Git history, test code, and production artifacts in their appropriate project locations.

---

## Updating

A newer release can be delivered as commits to the public repository.

From the workspace root:

```bash
pnpm workspace:update --dry-run
pnpm workspace:update
```

Review the proposed changes before applying updates, especially when you have customized your workflows, skills, or agent instructions.

---

## Design principles

1. **Specification before implementation:** understand the problem and agree on the expected behavior before coding.
2. **Approval before execution:** material work begins against an approved specification and plan.
3. **Tests derived from acceptance criteria:** every behavioral change should have observable test coverage.
4. **Red before Green:** prove that the test detects the missing behavior before implementing it.
5. **Refactor while green:** improve structure without losing verified behavior.
6. **Evidence over assertions:** record actual commands, results, and candidate identities.
7. **Review the exact candidate:** human review must correspond to the verified Git snapshot.
8. **Persist state outside the conversation:** the workspace is the durable source of execution context.
9. **Human ownership of decisions:** agents propose and execute; humans retain authority over consequential product and delivery decisions.

**SDD Space brings specification, implementation, testing, and delivery into one continuous, traceable lifecycle — with humans governing decisions and AI agents executing within approved boundaries.**