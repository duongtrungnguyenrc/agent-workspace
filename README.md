# SDD Space

**Language:** [Tiếng Việt](README.vi.md)

SDD Space is a local-first software development workspace that combines ticket management, coding agents, project knowledge, and spec-driven development. It provides a shared operating view for IDEs, terminals, coding agents, and a local web interface.

This repository contains the source workspace and development tools. The compiled public distribution has its own guide in [PUBLIC_README.md](PUBLIC_README.md).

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

```text
Developer / Reviewer
        |
        +--> Web UI (React/Vite)
        |
        +--> Coding agent (Claude Code/Codex)
                    |
                    +--> sdd CLI
                    +--> MCP server

Express API + Socket.IO
        |
        +--> Ticket service
        +--> Workspace services
        +--> SDD workflow engine
        +--> Knowledge Core
        |
        +--> SQLite
        +--> Artifact store
        +--> Git worktrees
```

The server and CLI run on the local machine. External connectors use their configured source services.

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

## Install and start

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
├── PUBLIC_README.md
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

## Working with tickets

Ticket types form a hierarchy:

- **Group:** product goal or capability
- **Feature:** use case and acceptance criteria
- **Task:** implementation scope and evidence

Create and inspect a task:

```bash
pnpm sdd ticket create --type task --kind feature --title "Add status filter"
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
pnpm sdd ticket local-review 1 \
  --status confirmed \
  --actor user
pnpm sdd ticket review 1
pnpm sdd ticket close 1
```

Use `pnpm sdd ticket --help` for the complete command reference.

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

For a release installation, use the installed `cli/sdd-mcp.mjs` instead. Agents discover `ticket_create`, `ticket_get`, `ticket_search`, `ticket_update`, `ticket_move`, and other ticket, workflow and skill tools. The CLI and board continue to share the same database. Approval, local review confirmation and deletion remain human operations. Workspace MCP is local stdio, not the authenticated project or run MCP mode. See the [agent ticket reference](.agents/skills/use-sdd-space/references/tickets.md).

Workspace-level agent settings live in `sdd-workspace.json` at the configured workspace root. Set `baseBranch` and `sources` there; `sources` contains workspace-relative directory paths (not globs) that hold source repositories. Use an empty array if there are no nested source repositories. `workspace_config_get({})` returns these values and any additional JSON properties to agents, so keep credentials out of this file. `pnpm sdd:worktree` uses the configured source roots; ensure each root's `.worktrees/` directory is ignored by the workspace Git repository.

```json
{
  "baseBranch": "main",
  "sources": ["source"]
}
```

## Project workspaces

To use SDD Space with an existing project:

```bash
export SDD_WORKSPACE="/absolute/path/to/project"
export SDD_DB="/absolute/path/to/project/.sdd-space/workspace.sqlite"

pnpm sdd:serve
```

Use the same environment variables in every terminal that operates on that project.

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
pnpm sdd:test:evaluation
pnpm sdd:build
pnpm sdd:test:local
```

Before handing off changes, run the smallest relevant test suite and the checks covering the changed surface.

## Public distribution

Build the compiled distribution:

```bash
pnpm --filter sdd-space run build:release
```

Output is written to `sdd-space/release/`. Installation and workspace-layout details for the distributed package are documented in [PUBLIC_README.md](PUBLIC_README.md).

## Technical documentation

- [Implementation guide](sdd-space/docs/implementation-guide.md)
