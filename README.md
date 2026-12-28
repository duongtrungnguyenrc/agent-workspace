# SDD Space

**Language:** [Tiếng Việt](README.vi.md)

SDD Space is a local-first software development workspace that combines ticket management, coding agents, project knowledge, and spec-driven development. It provides a shared operating view for IDEs, terminals, coding agents, and a local web interface.

This repository is for development. For installation and agent setup from the compiled release repository, see the [release README](public/README.md).

## What it provides

- Durable tickets with specifications, execution plans, approvals, questions, progress, and evidence
- Kanban and SDD review interfaces
- Local SQLite storage and project-scoped configuration
- MCP integration for coding agents
- Workflows and skills editable as Markdown
- Git metadata, commit tracking, pull requests, and verification evidence
- Knowledge Core and versioned context bundles
- Backup and restore workflows

## Architecture

```mermaid
flowchart LR
  Agent["Claude Code / Codex / Copilot / Antigravity"] --> Hooks["Native hooks"]
  Agent --> MCP["sdd-mcp --workspace"]
  Hooks --> CLI["sdd CLI"]
  Human["Reviewer"] --> UI["Web UI"] --> HTTP["HTTP API"]
  Human --> CLI
  MCP --> Service["Ticket service and runtime gates"]
  CLI --> Service
  HTTP --> Service
  Service --> DB[("SQLite")]
  Service --> Git["Git checkout and native tests"]
```

See the [end-to-end flow](sdd-space/docs/implementation-guide.md#current-ticket-first-flow-and-skill-map), [hook setup](.agents/skills/setup-sdd-runtime/SKILL.md), [Google Antigravity](public/README.md#google-antigravity) and [benchmark](benchmark/README.md).

## Requirements

- Node.js 24
- pnpm 11.0.9
- Git
- VS Code, Claude Code, or Codex (optional)
- GitHub CLI (optional)

Check the environment:

```bash
node --version
pnpm --version
git --version
```

## Set up the development checkout

From the repository root:

```bash
pnpm install --frozen-lockfile
pnpm sdd:build
pnpm sdd:serve
```

Open `http://127.0.0.1:8765`.

Useful health and CLI checks:

```bash
pnpm sdd --help
pnpm sdd ticket --help
curl http://127.0.0.1:8765/api/health
```

Stop the server with `Ctrl+C`.

### Run the UI in development mode

```bash
# Terminal 1
pnpm sdd:serve

# Terminal 2
pnpm sdd:dev
```

Open `http://127.0.0.1:5173`. Vite proxies API and Socket.IO requests to the backend on port 8765.

## Repository layout

```text
agent-workspace/
├── README.md
├── README.vi.md
├── public/
├── scripts/
├── sdd-space/
│   ├── cli/
│   ├── tickets/
│   ├── workspace/
│   ├── sdd/
│   ├── server/
│   ├── ui/
│   ├── scripts/
│   └── docs/
└── source/
```

## Runtime logs

Open **Runtime** at `/runtime` to follow managed hook decisions and workspace MCP ticket calls. Use the same SQLite workspace for the server and agents. Restart existing server and MCP processes after updating. Filter by source, outcome or ticket such as `SDD-42`. Expand a row inline to inspect its duration, reason and full response. Switch between formatted and raw JSON. Press Escape to collapse. Scrolling pauses the tail. **Resume** returns to the newest events.

The UI keeps up to 2,000 recent entries and renders the visible rows plus a small margin. SQLite retains 10,000 entries. Only expanded rows fetch output. Older events may lack output. The log stores the full response as delivered, with no additional masking or length limit. Responses can include sensitive ticket content or an echoed prompt. Protect workspace access and backups. Storage size depends on response size. Read-only sessions and unrelated tools are skipped. A successful preflight indicates permission to proceed. Verify execution separately in the ticket evidence.

## Working with tickets

Ticket types form a hierarchy:

- **Group:** product goal or capability
- **Feature:** use case and acceptance criteria
- **Task:** implementation scope and evidence

Manual example. Replace `1` with the created task ID. The user approves the plan before the agent starts.

```bash
pnpm sdd ticket create --type task --title "Add status filter"
pnpm sdd ticket list --json
pnpm sdd ticket get 1 --json
```

Update the specification and execution plan:

```bash
pnpm sdd ticket update 1 \
  --specification @specification.md \
  --execution-plan @plan.md
```

Approval and implementation flow:

```bash
pnpm sdd ticket approve 1 --actor user
pnpm sdd ticket start 1
pnpm sdd ticket progress-log 1 \
  --step 1 \
  --step-status completed \
  --description "Checked the API and UI"
```

Use `pnpm sdd ticket --help` for the complete command reference.

After all steps, [verify and request review](sdd-space/docs/implementation-guide.md#approval-gate) of the exact candidate. Wait for human confirmation before delivery.

### Agent access through workspace MCP

Configure a trusted local MCP client with a stdio server:

```json
{
  "command": "node",
  "args": ["/absolute/path/to/sdd-space/sdd/mcp.mjs", "--workspace"],
  "env": {
    "SDD_WORKSPACE": "/absolute/path/to/project",
    "SDD_DB": "/absolute/path/to/project/.sdd-space/workspace.sqlite"
  }
}
```

For a release installation, use the installed `cli/sdd-mcp.mjs` instead. Agents discover `ticket_create`, `ticket_get`, `ticket_search`, `ticket_update`, `ticket_move`, and other ticket, workflow and skill tools. The CLI and board continue to share the same database. Approval, local review confirmation and deletion remain human operations. Workspace MCP is local stdio. See the [agent ticket reference](.agents/skills/use-sdd-space/references/tickets.md).

## Project workspaces

To use SDD Space with an existing project:

```bash
export SDD_WORKSPACE="/absolute/path/to/project"
export SDD_DB="/absolute/path/to/project/.sdd-space/workspace.sqlite"

pnpm sdd:serve
```

### Managed planning

In the board or ticket detail, **Approve** rechecks the graph and tracked source for the displayed plan version, even if HEAD changed. If the version changed, reload and review it. Incomplete evidence, unavailable source, unresolved conflicts and missing assessments still block approval. CLI approval requires a fresh planning context.

Follow [managed planning and execution](.agents/skills/use-sdd-space/references/tickets.md#managed-planning-and-execution). For a draft task, finish all pages before each specification or plan write and refresh before handing off for review. Example for a tracked file in the current checkout.

```bash
pnpm sdd ticket agent-context 42 --role planning --query "inventory limit" --path src/inventory.ts --json
```

While `planning_evidence.complete` is false, repeat with `--after-event-id` set to the latest `event_id`. Record the **branch and full SHA** per repository and reassess the diff at start and resume. Propose a revision if the approach no longer fits.

### Query task context from an agent

Use `ticket_agent_context` over workspace MCP or run:

```bash
pnpm sdd ticket agent-context 42 --query "inventory limit" --path src/inventory.ts --role review --json
```

The response combines matching linked knowledge revisions and one tracked file from the live checkout. Use
`implementation` for current source or `review` to include its diff against HEAD. Pass `checkout` (CLI
`--checkout`) for a Git checkout within the configured workspace. Re-run the query on resume to read current
code. A harness can call the same operation from a hook. The role selects output and carries no action authority.

Use the same environment variables in every terminal that operates on that project.

For a managed task, the local coordinator creates an implementation assignment after plan approval and a review
assignment with its native verifier pinned:

```bash
pnpm sdd ticket agent-assign 42 --role implementation --query "inventory limit" --path src/inventory.ts --json
```

For runtime work, pin the TDD policy before assignment and follow the [managed verifier instructions](public/README.md#start-or-resume-a-managed-session) for the structured reporter and review assignment. The primary file supplies the code excerpt. List additional allowed candidate paths with `--scope`. Pass only the appropriate assignment token to each agent. A harness maps its start and resume events to
`ticket_agent_hook` with `step-start` or `step-resume`. A tools-only agent uses
`ticket_assignment_context`. Both take the ticket ID and assignment token. The CLI equivalent is
`agent-hook`. A harness can also send `before-action` with `start-implementation`, `run-tdd`, `verify` or
`request-review` for a preflight decision. Direct shell invocations of lifecycle commands and managed
`sdd tdd-check --ticket <id> --input <snapshots.json>` are classified by the same hook. Standalone
`--root` replay cannot unlock a managed ticket. SDD repeats the checks when executing the action. The token gates
starting implementation, running the pinned TDD cycle, executing the verifier and requesting review according
to its role. Keep it out of logs and the ticket body. A local process with write access to the checkout or database
shares the coordinator's trust boundary. Enforcement covers SDD operations and the reviewed Git candidate.

Project `PROJECTS.md` capability bindings for this flow accept the built-in `ticket-graph` (`project-knowledge`),
`git-worktree` (`code-exploration`) and `ticket-check` (`native-verification`) providers. The review assignment uses
the same baseline as implementation. Review requires refreshed context on a clean candidate with passing verification,
then the existing human confirmation.

Each approval has a durable execution ID. The runtime records the stage, managed workflow version, candidate
verification reference, and context checkpoints in SQLite. Existing executions keep the original managed workflow
(version 1). A restarted agent can resume with its assignment token and get the same execution ID, refreshed
context and the next action for its role.

Assignment tools accept `max_bytes` and report omitted fields when the response reaches the budget.
For a smaller response, pass `categories` to `ticket_assignment_context` or to `ticket_agent_hook` on start/resume
(for example, `["task", "knowledge"]`), or `--categories task,knowledge` to the assigned CLI `agent-context` or `agent-hook`.
The selectable payloads are task excerpts, knowledge results and query, source content and diff, and capability bindings
(`task`, `knowledge`, `source`, `capability`). By default, all are eligible. The byte limit still applies, and
`omissions` reports fields excluded by selection or budget. Selection changes only what is returned; the runtime still
checks the complete assignment snapshot and returns its checkpoint and next action.
Call `ticket_assignment_source` to read a tracked path within the assignment scope without changing the
active checkpoint. `source_deliveries` lists the latest 100 successful managed reads in chronological order:
assignment, path, Git HEAD, SHA-256 of the delivered `code` object, budget, response size, omissions and timestamp.
`source_deliveries_truncated` indicates older records. No source text or diff is stored in this history.
Call `ticket_assignment_knowledge` with the ticket ID, assignment token and a query to search the linked ticket graph
without reading source or refreshing the checkpoint. It returns up to five redacted results within `max_bytes`
(8,192 by default, capped by the pinned execution policy). `knowledge_deliveries` lists the latest 100 successful
reads with delivered revision IDs, effective budget, response size and truncation, not queries or snapshots.
`knowledge_deliveries_truncated` indicates older records. Use `view: "current"` for focused knowledge and briefs. Check `check.state` even with zero hits. On a non-clear result stop managed work and follow [conflict checks](.agents/skills/use-sdd-space/references/knowledge-and-workflow.md#conflict-checks). Set `SDD_AGENT_CONTEXT=current` on workspace MCP to opt into current reads and compact update, move and progress replies. Keep history for explicit investigation.
Use `sdd ticket agent-evidence <id> --json` or the read-only `ticket_agent_evidence` MCP tool
to inspect the active execution, the native verification reference, and up to 100 recent checkpoints across both
roles. `transitions` returns the
latest 100 recorded transitions in chronological order; `transitions_truncated` indicates whether older
entries were omitted. Updating an existing workspace does not reconstruct past transitions.
`policy_violations` lists the latest 100 authenticated `before-action` denials in chronological order,
with assignment ID, action, stage, reason code and timestamp. `policy_violations_truncated` indicates older entries.
The history excludes invalid credentials and operational errors. A denied preflight does not advance the execution.
`context_deliveries` reports the latest 100 checkpointed responses in order, with budget, assembled response
size, included knowledge revisions, and omitted fields. `context_deliveries_truncated` indicates older entries.
The runtime stores this metadata without copying context content into the history.

An optional `.sdd-agent-policy.json` in the checkout sets `version: 1`, `require_clean_start`,
`block_unresolved_contradictions`, `context_max_bytes` (1,024 through 32,768), `context_by_stage`,
and `context_skills` (a list of installed skill names, empty by default).
Set `context_by_stage: true` to use the pinned workflow's next action as the default payload selection:
starting implementation gets task, knowledge, and capabilities; active implementation gets all four categories;
verification gets task, source, and capabilities; requesting review gets task and knowledge. Waiting and confirmed
actions omit all four optional payloads but retain execution metadata. Explicit categories override these defaults.
SDD pins the policy when creating the execution. The configured checks apply in addition to approval,
assignment scope and candidate verification.

Call `ticket_assignment_skill` with the ticket ID, current assignment token, and an allowed skill name to
read only that installed `SKILL.md`. The result includes the redacted content and its SHA-256 revision.
The response must fit both the execution context budget and 8,192 bytes. The tool does not load references or
refresh the checkpoint. Execution evidence lists the latest 100 successful `skill_deliveries` in chronological
order, with assignment, name, revision, response size, and timestamp. `skill_deliveries_truncated` indicates
older records. No skill text or assignment token is stored in this history. Catalog reads through
`workspace_skill_get` are unchanged.

#### Test agent sessions

For Claude Code, Codex, Copilot and Antigravity setup in a compiled workspace, see [Connect an AI coding agent](public/README.md#connect-an-ai-coding-agent).

Run the agent simulation with:

```bash
node --test --test-name-pattern='simulated agent' sdd-space/tests/scripts/local-smoke.test.mjs
```

It checks exact graph revisions and source content, CLI and hook parity, denied transitions, refresh after code changes,
scoped review, pinned native verification and the human review handoff.

## Workflows and skills

Workflow behavior is stored in Markdown under `.agents/workflows/`. Agent discovery metadata is stored under `.agents/skills/`. Editing workflow files or skills does not require changes to the server binary.

```bash
pnpm sdd workflows
pnpm sdd workflow task-planning
pnpm sdd skills
```

## Development and verification

```bash
pnpm sdd:check
pnpm --filter sdd-space test:workspace
pnpm sdd:test:contracts
node --test benchmark/run-retrieval.test.mjs
pnpm sdd:build
pnpm sdd:test:local
```

Before handing off changes, run the smallest relevant test suite and the checks covering the changed surface.

## Public distribution

Build the compiled distribution:

```bash
pnpm --filter sdd-space run build:release
```

Output is written to `sdd-space/release/`. The [publish workflow](.github/workflows/publish-public-release.yml) overlays `public/` onto that output before publishing it to the release repository. [public/README.md](public/README.md) becomes the release repository's README.

## Technical documentation

- [Implementation guide](sdd-space/docs/implementation-guide.md)
