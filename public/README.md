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
        SPEC["Write scenarios, exceptions and contracts"]
        AC["Define observable, independently verifiable Acceptance Criteria"]
        PLAN["Plan steps and dependencies against a branch and full commit SHA"]
        TESTPLAN["Map each behavioral AC to native test cases, fixtures and expected outcomes"]
        APPROVAL{"Human approves this exact specification and plan revision?"}
        REVISE["Revise scope, requirements or plan"]
    end

    subgraph SDD3["SDD · 3. CONTROLLED IMPLEMENTATION"]
        PREPARE["Compare checkout to planned SHA and establish baseline"]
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

For agent-assisted setup, ask the agent to use the `setup-sdd-runtime` skill from `.agents/skills/`. It is only needed for installation and troubleshooting, not everyday ticket work.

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

Use the native plugin. If you previously installed standalone SDD hooks, first run `sdd agent-hooks uninstall --harness codex` in the workspace. Codex combines plugin and project hooks rather than replacing one with the other.

```bash
codex plugin marketplace add /absolute/path/to/sdd-space/integrations/codex
codex plugin add sdd-space-runtime@sdd-space-local
```

Trust the workspace and review the plugin definitions in `/hooks`. Installing the plugin does not grant hook trust. The plugin is installed in the selected `CODEX_HOME`; hooks remain inactive unless the session opts into SDD work or receives an assignment. If plugin installation is unavailable, use `sdd agent-hooks install --harness codex` **instead of** the plugin and review those hooks in `/hooks`. To uninstall the plugin, run `codex plugin remove sdd-space-runtime@sdd-space-local`. To uninstall the standalone fallback, run `sdd agent-hooks uninstall --harness codex` in the workspace.

Merge this MCP entry into `.codex/config.toml` without overwriting existing settings:

```toml
[mcp_servers.sdd_workspace]
command = "sdd-mcp"
args = ["--workspace"]
env_vars = ["SDD_WORKSPACE", "SDD_DB", "SDD_AGENT_WORKFLOW", "SDD_AGENT_TICKET_ID", "SDD_ASSIGNMENT_TOKEN"]
```

### GitHub Copilot CLI and VS Code

From the workspace, load the bundled native plugin for this CLI launch:

```bash
copilot --plugin-dir /absolute/path/to/sdd-space/integrations/copilot/runtime
```

Add a local stdio MCP server named `sdd_workspace` with command `sdd-mcp` and argument `--workspace` (use `/mcp` in the CLI). Both `sdd` and `sdd-mcp` must be on the harness's PATH.

In VS Code, select the **Copilot** session target, not **Local**, **Claude**, or **Codex**. Open **Agent Customizations**, use **Install a plugin from source**, and select the same `runtime` directory. Add the MCP server through **MCP: Add Server**. Review the plugin and hook permissions before starting a session. Launch the harness in an environment that provides the SDD variables described below; do not store assignment tokens in editor settings or MCP JSON. To disconnect, omit `--plugin-dir` or disable the plugin in VS Code, and remove the MCP entry if no longer needed.

The plugin requires `userPromptTransformed` support (tested on Copilot CLI 1.0.120). It retains the original transformed prompt and appends graph or active-step context. That hook cannot block a model turn; if it fails, use the MCP context commands below. This package does not integrate Copilot Cloud or its remote state, and does not register Copilot subagent hooks.

### Google Antigravity

Use the [hook manifest](integrations/antigravity/runtime/hooks.json) and [MCP configuration](integrations/antigravity/runtime/mcp_config.json) in the release. The installer reads the hook manifest directly. Check workspace servers in an active session with `/mcp`.

Run from the workspace root with the current release on PATH. Merge this server into `.agents/mcp_config.json`.

```json
{
  "mcpServers": {
    "sdd_workspace": { "command": "sdd-mcp", "args": ["--workspace"] }
  }
}
```

```bash
sdd agent-hooks install --harness antigravity
SDD_WORKSPACE="$PWD" SDD_AGENT_WORKFLOW=work agy
```

The installer manages the `sdd-space` entry in `.agents/hooks.json`. Check it with `/hooks` in the CLI. Start a fresh session with the same workspace and environment for hooks and MCP. In work mode, PreInvocation injects intake on the first model call of a user turn. SessionStart restores an existing assignment. Assigned PreInvocation refreshes only when the checkpoint changes. PreToolUse checks managed start, step updates and review requests through both lazy and eager MCP calls. PostToolUse records successful observations. Antigravity ignores failed hook commands, so the SDD service also validates each operation. Remove the hook with `sdd agent-hooks uninstall --harness antigravity`. [Hooks](https://antigravity.google/docs/hooks) · [MCP](https://antigravity.google/docs/mcp)

```mermaid
flowchart TD
  A{"Assignment?"} -->|Yes| B["SessionStart restores checkpoint"]
  A -->|No| C{"Work mode, invocationNum = 0 and nonempty lastUserInput?"}
  C -->|Yes| D["PreInvocation injects intake"]
  C -->|No| E["No intake"]
  B --> F["PreToolUse for start, step update or review"]
  F -->|Denied| G["Return deny and reason"]
  F -->|Allowed| H["SDD checks the operation again"]
  H -->|Tool returned without error| I["PostToolUse records observation"]
  I --> J["PreInvocation injects context if checkpoint changed"]
  J --> F
```

If a relative edit from the workspace root cannot resolve Git evidence, retry the tool with the absolute file path inside the approved checkout. The hook does not redirect the original write. Managed actions acquire or resume their assignment when the checkout and ticket match.

Antigravity `write_file` and `edit_file` calls report their destination in `toolCall.args.Path`. Reload the updated workspace hook registration to pick up both tool matchers.

### Hook confirmations

Reply naturally in the same conversation when a hook asks for a decision. No keyword, command or ticket ID is required. The agent interprets your reply to the specific question and reports consent or refusal through the native hook checkpoint. If the reply is unclear, the agent asks for clarification instead. The hook accepts the decision once for that session and requires the identical action to be retried within five minutes. A later reply or a different pending action invalidates the previous checkpoint.

For an eligible unapproved task, the agent presents the current plan. If you approve it, the hook records approval on retry. Reads do not require consent, and subsequent edits within the active assignment do not ask again. Assignment takeover and commits with extra staged files are separate confirmations; neither grants verification, conflict resolution, local review confirmation, or publication.

Isolated tests exercised native JSON through the CLI and SQLite. Live Antigravity discovery and injection remain unverified. PostToolUse alone never advances the step.

### Runtime logs

Open **Runtime** at `/runtime` to follow managed hook decisions and workspace MCP ticket calls. Use the same SQLite workspace for the server and agents. Restart existing server and MCP processes after updating. Filter by source, outcome or ticket such as `SDD-42`. Expand a row inline to inspect its duration, reason and full response. Switch between formatted and raw JSON. Press Escape to collapse. Scrolling pauses the tail. **Resume** returns to the newest events.

The UI keeps up to 2,000 recent entries and renders the visible rows plus a small margin. SQLite retains 10,000 entries. Only expanded rows fetch output. Older events may lack output. The log stores the full response as delivered, with no additional masking or length limit. Responses can include sensitive ticket content or an echoed prompt. Protect workspace access and backups. Storage size depends on response size. Read-only sessions and unrelated tools are skipped. A successful preflight indicates permission to proceed. Verify execution separately in the ticket evidence.

### Load context for the current step

Use `view: "current"` for focused knowledge and briefs. Check `check.state` even with zero hits. On a non-clear result stop managed work and follow [conflict checks](.agents/skills/use-sdd-space/references/knowledge-and-workflow.md#conflict-checks). Set `SDD_AGENT_CONTEXT=current` on workspace MCP to opt into current reads and compact update, move and progress replies. Keep history for explicit investigation.

Start with [agent instructions](AGENTS.md). This README is for operators. Use `setup-sdd-runtime` for installation or troubleshooting. During ticket work, reuse fresh hook context and fetch only missing information.

| Situation | Context to use |
| --- | --- |
| Q&A | Use `read-only` and query just the relevant record. |
| No assignment | Use intake results. For a known task with missing details, call `ticket_brief` with `max_bytes: 4096` and inspect `manifest.omitted`. |
| Planning | Complete the required pages below even when a summary is available. |
| Assigned work | Continue from the checkpoint. Call `ticket_assignment_context` if missing or stale. Refresh on step or stage changes. |

Runtime work tickets select context by stage. Use `ticket_assignment_source`, `ticket_assignment_knowledge` or `ticket_assignment_skill` for specific gaps. These reads leave the checkpoint unchanged. The skill must be listed in the ticket workflow. Only `SKILL.md` is delivered and the entire response must fit 8,192 bytes. Read individual reference sections locally when needed and permitted.

### Start with graph and specification

Set `SDD_WORKSPACE` to the workspace and `SDD_AGENT_WORKFLOW=work` for intake. Use `read-only` for Q&A. A single valid task ID leads to planning context. For a group or feature select a child task. Clarify scope before creating a draft task if the ID is unknown or nothing matches. Ask the user to choose among multiple IDs or inferred matches.

When managed intake returns `scope-pending`, it includes an `intake_id`. To choose one of its listed candidates, run `sdd agent-intake confirm <handle> <ticket-id>` yourself from a separate local terminal in the same workspace. An agent can read the saved decision after restart with `sdd agent-intake resume <handle>`. Confirmation selects scope only; it does not approve a plan or authorize implementation. The command rejects confirmation from marked agent sessions; it is not a sandbox for processes with direct workspace access.

In the board or ticket detail, **Approve** rechecks the graph and tracked source for the displayed plan version, even if HEAD changed. If the version changed, reload and review it. Incomplete evidence, unavailable source, unresolved conflicts and missing assessments still block approval. CLI approval requires a fresh planning context.

For a runtime-managed task, load `ticket_planning_context` before editing the specification or plan, then refresh it before handing off for review. The runtime checks the exact graph revision references and tracked source against the saved context. Resolve graph conflicts before proceeding. Change the task's parent separately and reload context for the new scope before editing the plan.

When `planning_evidence.complete` is false, repeat the request with the same task, query, checkout and path, passing the last `event_id` as `after_event_id` (CLI `--after-event-id`). Concatenate the text fragments for each revision in offset order and parse the JSON. A stale continuation requires a fresh read. The runtime compares the full tracked file even when the displayed excerpt is truncated.

Example `ticket_planning_context` input for a tracked file. Highlight the **branch and full SHA**, inspect the diff before implementation and seek reapproval if the approach changes.

```json
{"id":42,"query":"inventory limit","path":"src/inventory.ts"}
```

### Start or resume a managed session

### Four-phase workflow runs

Startup creates `sdd.workspace.json` when missing. Check `sdd config --json` for configured Git roots and the three approval flags. Use the [workflow run guide](.agents/skills/use-sdd-space/references/tickets.md#workflow-run) for Intake, SDD, TDD and Deliver. The Plan tab shows the current gate and execution trace. For GitHub delivery, set `delivery.command` to an argument array such as `["node", "/absolute/path/to/cli/github-delivery.mjs", "owner/repository", "main", "origin"]` with authenticated `gh`. Use a separate task per Git root.

### Tickets without a workflow run

Keep the MCP server name `sdd_workspace` so the hook matchers recognize its tools. Start the harness and MCP in `SDD_AGENT_WORKFLOW=work`. After plan approval, request implementation with `ticket_move` to `in_progress` or `sdd ticket start 42`. The hook selects the tracked planning file, paths in backticks in the approved plan and pinned test files. It resolves the task checkout from the Git branch or its ancestor's `source/.worktrees/SDD-42/<project>`. The session refreshes the checkpoint on use. No token setup is needed. For automatic review, the agent prepares the native command for the scoped repository and records it in the ticket’s approved plan. For a managed run with missing inputs or a changed scope, use `workflow_run_reopen_sdd`, update the same ticket, and call `workflow_plan_validate` before returning to TDD. The runtime reuses the existing worktree and applies the configured review gate.

A plain `git commit -m "Save local candidate"` uses staged paths. Push, PR and merge still need a verified, reviewed HEAD. If a start or edit targets an unapproved task with a complete, current plan, the hook asks the agent to present that plan and request approval. Once the agent reports consent through the [hook confirmation checkpoint](#hook-confirmations), retrying the same operation records approval for that version and rechecks the normal gates. A changed plan needs fresh approval.

For extra staged paths or a session handoff, answer the specific question naturally in the same conversation. The retry must match the pending operation and happen within five minutes; consent is single-use. These confirmations cannot approve a plan or grant verification or delivery rights.

**Explicit assignment** remains available for a coordinator. Replace `42`, the query, and the tracked file with values for the assigned task:

```bash
export SDD_WORKSPACE="/absolute/path/to/workspace"
sdd ticket agent-assign 42 --role implementation --query "inventory limit" --path src/inventory.ts --json
```

Launch the agent from the workspace or its assigned checkout. In the agent process environment, set `SDD_WORKSPACE` to the same path, `SDD_AGENT_TICKET_ID` to the numeric ticket ID, and `SDD_ASSIGNMENT_TOKEN` to the returned `assignment_token`. Set `SDD_DB` if the workspace uses a custom database. Keep the token out of prompts, source control, and agent settings; local MCP supplies it from the process environment.

Without an assignment or explicit workflow mode, ordinary MCP tools remain available and hooks stay inactive. Hooks track session lifecycle, observe MCP start, step updates and review calls, and track subagents on Claude Code and Codex. Post-tool observations do not prove success; the runtime still checks managed actions when hooks do not run. Forced exit may omit the session-end event without deleting the stored checkpoint.

Native prompt delivery was tested with Claude Code 2.1.181, Codex CLI 0.178.0, and Copilot CLI 1.0.120. VS Code setup uses the Copilot harness's plugin format; editor execution has not been verified. SDD preflight can deny a managed MCP call, but a permitted call still follows the harness's own approval settings. If hooks are unavailable, use `ticket_planning_context` for graph and source discovery and `ticket_agent_hook` with `step-resume` for the current assigned step. A Copilot Cloud job cannot read the developer's local SQLite database.

Declare native TDD in the ticket's execution plan before approval, in one fenced `sdd-tdd` block containing JSON with `criterionId`, `testId`, `expectedRedAssertion`, `testFiles`, and `command`. List repository-relative paths to tests, fixtures, configuration and reporter inputs. Set `command` to a JSON array containing the absolute executable followed by the arguments for the native runner that emits the structured case report. For plans without a TDD block, the standard verifier and review gates still apply.

For managed edits with native TDD, list the test paths in both the implementation scope and the plan's `sdd-tdd` block. Start implementation, write the test and preserve a clean test-only Git snapshot. With the review assignment on that clean commit, run `sdd tdd-check --ticket 42 --phase red` on the clean checkout. Pass an explicit `--input` only when replaying a distinct Red checkout. Resume the implementation assignment on the same commit. The expected native assertion unlocks in-scope production edits through supported edit tools. Refresh after a change. A changed test fingerprint, branch, HEAD or reviewer requires fresh Red evidence. The agent prepares disposable snapshots for the final replay and runs each managed command in a separate tool call. Delivery commits stay gated by human review. A failed or interrupted native replay blocks verification until a successful rerun. The final three-snapshot replay is still required.

Use direct commands. Shell wrappers, arbitrary scripts and external editors can escape hook observation. Hooks cannot sandbox Git or filesystem access. Only runtime evidence unlocks managed verification. Reinstall the plugin or upgrade both event matchers in local copies after updating.

Rerun hook installation to upgrade existing registrations. For runtime tickets reuse the changed checkpoint from Claude Code or Codex PostToolUse or Antigravity PreInvocation. If a stale native session blocks a step, send a fresh prompt or restart the session. Copilot refreshes on the next prompt. After implementation, resume the review assignment on the clean candidate. Create an input JSON with `red` and `green` set to absolute paths of the two clean Git snapshots. With the review assignment's ticket ID and token in the environment, run:

```bash
sdd tdd-check --ticket 42 --input /absolute/path/to/snapshots.json
```

The runtime executes the pinned test on Red, Green and the assigned final candidate. Only the runtime's own result can unlock verification and review for that approved execution and candidate. A standalone `tdd-check` does not unlock the managed gate.

Use the removal instructions for your harness above. For Claude Code run `claude plugin uninstall sdd-space-runtime@sdd-space-local --scope local`. Remove the MCP entry separately if no longer needed.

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
pnpm sdd ticket create --type task --title "<title>"
pnpm sdd ticket update <ticket-id> --specification @specification.md
pnpm sdd ticket approve <ticket-id>
pnpm sdd ticket progress <ticket-id> --percent 50 --note "<progress>"
pnpm sdd ticket hold <ticket-id>
```

### Review and delivery

Request review after verification. Only the human reviewer confirms the verification event before delivery.

```bash
pnpm sdd ticket local-review <ticket-id> --status requested --description "<review notes>"
pnpm sdd ticket local-review <ticket-id> --status confirmed --actor user --verification-event-id <event-id>
pnpm sdd ticket add-commit <ticket-id> --commit-hash <sha>
pnpm sdd ticket pr <ticket-id> --pr-url <url> --pr-status <status>
pnpm sdd ticket pipeline <ticket-id> --pipeline-status <status> --pipeline-url <url>
pnpm sdd ticket close <ticket-id>
```

A request to close a ticket or move it to `in_review` is sufficient for that status change, even after a revision change. This leaves verification and Git delivery approvals unchanged.

### TDD verification

For standalone TDD verification outside the managed review gate, run the following command.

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