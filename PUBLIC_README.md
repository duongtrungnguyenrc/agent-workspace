# SDD Space

A local control plane for building software with coding agents.

SDD Space gives an AI coding agent a durable record of what it was asked to do, what it decided, what you approved, and what it changed. Tickets, plans, approvals, questions, progress, commits, and pull requests live in a single SQLite file next to your code. The agent uses MCP for project data and workspace tickets; you can still use the web UI or the existing CLI.

It runs entirely on your machine. The local Engine and MCP operate on project data. External connectors use their configured source services.

```
                      ┌──────────────────────────────┐
  you ───────────────▶│  Web UI at 127.0.0.1:8765    │
                      │  board · SDD review          │
                      └──────────────┬───────────────┘
                                     │
                      ┌──────────────▼───────────────┐
  Claude Code ───────▶│  SDD Space                 │──▶ .sdd-space/workspace.sqlite
  Codex       ───────▶│  CLI · API · MCP server      │──▶ .agents/ (skills, workflows)
                      └──────────────┬───────────────┘
```

---

## Table of contents

- [What this repository contains](#what-this-repository-contains)
- [Requirements](#requirements)
- [Install from scratch](#install-from-scratch)
- [Where your work lives](#where-your-work-lives)
- [Connect a coding agent](#connect-a-coding-agent)
- [Ticket-first project walkthrough](#ticket-first-project-walkthrough)
- [The working loop](#the-working-loop)
- [Workflows](#workflows)
- [Skills](#skills)
- [Instructions: AGENTS.md and PROJECTS.md](#instructions-agentsmd-and-projectsmd)
- [Security and your data](#security-and-your-data)
- [Updating](#updating)
- [CLI reference](#cli-reference)
- [Environment variables](#environment-variables)
- [Troubleshooting](#troubleshooting)

---

## What this repository contains

This is the **compiled distribution**. The TypeScript and React sources are maintained separately and are not published here; what you get is everything needed to run it:

| Path                           | What it is                                                                                       |
| ------------------------------ | ------------------------------------------------------------------------------------------------ |
| `cli/sdd.mjs`                  | The whole application — CLI, HTTP server, Socket.IO, and the local Engine, bundled into one file |
| `assets/dist/`                 | The compiled web UI                                                                              |
| `.agents/workflows/`           | What the agents do, stage by stage. Plain Markdown you can edit                                  |
| `.agents/skills/`              | How an agent discovers what this workspace can do                                                |
| `.agents/templates/`           | Starting point for a skill of your own                                                           |
| `AGENTS.md`                    | The rules every agent reads before it starts                                                     |
| `scripts/update-workspace.mjs` | Pulls a newer release into your workspace without losing your edits                              |

Everything under `.agents/` is yours to change. That is the point: behaviour lives in Markdown you own, not in the binary.

---

## Requirements

**Required**

- **Node.js 22.5 or newer.** The database layer uses Node's built-in `node:sqlite`, which does not exist in earlier versions. Check with `node --version`.
- **pnpm** (recommended) or npm. Install pnpm with `npm install -g pnpm` or `corepack enable`.
- **git**, for updates and for anything the agent does with branches and commits.

**Optional, but this is most of the value**

- **A coding agent CLI** on your `PATH` — [Claude Code](https://claude.com/claude-code) (`claude`) or [Codex](https://developers.openai.com/codex/cli) (`codex`). Without one you still get the board, the tickets, and the workflows; with one you can connect the external agent to workspace MCP.
- **GitHub CLI** (`gh`), if you want the agent to open pull requests.

SDD Space runs on macOS, Linux, and Windows (WSL recommended on Windows).

---

## Install from scratch

### 1. Get the repository

```bash
git clone <this-repository-url> sdd-space
cd sdd-space
```

Keep the `.git` directory. It is how updates are delivered — there is no separate updater channel or version file.

### 2. Install dependencies

```bash
pnpm install --prod
```

or, with npm:

```bash
npm install --omit=dev
```

Nothing is compiled at install time; this only fetches the runtime packages the bundled server needs.

### 3. Start it

```bash
pnpm start
```

You should see:

```
SDD Space running at http://127.0.0.1:8765
SQLite database: /path/to/sdd-space/.sdd-space/workspace.sqlite
```

Open <http://127.0.0.1:8765>. The database file is created on first run.

To use a different port or interface:

```bash
pnpm sdd serve --port 9000
```

Binding to anything other than loopback is refused until you turn on LAN mode and set a password — see [Security and your data](#security-and-your-data).

### 4. Put something on the board

An empty board is hard to judge. This creates a small set of example tickets so you can see the shape of things:

```bash
pnpm sdd ticket seed
```

Refresh the browser. Delete them whenever you like with `pnpm sdd ticket delete <ticket-id> --cascade`.

### 5. Stop it

`Ctrl+C`. Everything is in `.sdd-space/`; nothing else on your machine was touched except the encryption key described under [Security and your data](#security-and-your-data).

---

## Where your work lives

SDD Space needs to know which directory is "the workspace" — where `.agents/` is read from and where `.sdd-space/` is written. It works this out by walking up from the current directory, looking for `.sdd-space/workspace.sqlite`, then `.sdd-space`, then `.git`. So commands work from any subdirectory of your project, not just its root.

There are two sensible layouts.

### Layout A — this repository is the workspace

Good for a new project, or for trying it out. Put your code under `source/`, or anywhere inside the clone.

```
sdd-space/            ← you started the server here
├── .agents/            ← workflows and skills
├── .sdd-space/       ← the database
├── source/             ← your project
└── cli/ assets/ ...
```

Nothing more to do. This is what you already have after `pnpm start`.

### Layout B — your existing repository is the workspace

Better when you already have a project with its own git history. Copy the agent configuration into it and run the bundled CLI from inside it:

```bash
cd /path/to/your-project
cp -R /path/to/sdd-space/.agents .
cp /path/to/sdd-space/AGENTS.md .

node /path/to/sdd-space/cli/sdd.mjs serve
```

The database lands at `/path/to/your-project/.sdd-space/`, the workflows are the copies you now own, and the agent sees your code. Add `.sdd-space/` to your project's `.gitignore` unless you want the ticket history committed — it is a legitimate choice either way, and a team that wants shared history commits it.

A shell alias makes this comfortable:

```bash
alias sdd='node /path/to/sdd-space/cli/sdd.mjs'
```

If you would rather not copy anything, point at the workspace and the database explicitly instead — they are separate settings, and both are needed:

```bash
SDD_WORKSPACE=/path/to/your-project \
SDD_DB=/path/to/your-project/.sdd-space/workspace.sqlite \
  pnpm start
```

---

## Connect a coding agent

Connect a coding agent to workspace MCP for ticket data.

1. **Install one.** `claude` or `codex` must be on your `PATH`. Check with `which claude` or `which codex`.
2. **Create the folder it reads.** A skill becomes visible to an agent through a symlink from that agent's own skills directory. Create the folder once in your workspace root and the link toggles turn on:

   ```bash
   mkdir -p .claude/skills    # for Claude Code
   mkdir -p .codex/skills     # for Codex
   ```

3. **Link the skills.** Open the **Skills** page and switch on _Claude Code_ or _Codex_ for each skill you want that agent to see. The symlink points into `.agents/skills/`, so editing a skill changes it everywhere at once.

4. **Connect workspace MCP.** Configure a trusted local stdio server in the agent host with command `node` and arguments `/absolute/path/to/cli/sdd-mcp.mjs --workspace`. Set `SDD_WORKSPACE` to your absolute workspace path and use the same `SDD_DB` override as the CLI and board, if any. The agent uses tools such as `ticket_create` and `ticket_move`; approval, local review confirmation, and deletion remain human operations.

---

## Ticket-first project walkthrough

This walkthrough describes the target architecture for the ticket-first redesign. The setup and command reference below describe the current distribution. The redesign removes Workflow Runs, including their runtime and storage. It has no compatibility or migration path for existing data.

Imagine a billing team asks its coding agent to make invoice exports retryable. The team works in its existing Git repository. The agent reads project instructions and uses workspace MCP to retrieve tickets. The team uses the board to inspect context, answer questions, approve a plan, and review the implementation.

### 1. Intake, retrieval, and approval

```mermaid
flowchart TD
  subgraph Input["1. Intake"]
    U["User prompt / issue / document / Q&A / change request"]
    S["workspace MCP or CLI"]
    Find["Known ticket ID or ticket_search by feature, issue ID, or keyword"]
    Create["ticket_create or ticket_update"]
  end
  subgraph Read["2. Context retrieval"]
    Get["ticket_get(task)"]
    Brief["ticket_brief(task, max_bytes)"]
    Branch["ticket_branch_history(feature, include_snapshots)"]
    Graph["ticket graph traversal"]
    Rev["Exact ticket revisions"]
    Prov["Original provenance and source snapshot"]
    Omit["Byte-budget omission manifest"]
  end
  subgraph Decide["3. Clarification and planning"]
    Conflict{"Contradiction or missing context?"}
    Q["Q&A evidence ticket"]
    D["Decision ticket revision"]
    Inspect["Read AGENTS.md, project rules, code and native tests"]
    Spec["Task specification with citations"]
    Plan["Execution plan and acceptance criteria"]
    Approve["Approval on exact task revision"]
  end
  U --> S --> Find --> Create
  Find -->|Existing ticket needs no update| Get
  Create --> Get
  Get --> Brief
  Brief --> Branch
  Brief --> Graph
  Graph --> Rev
  Graph --> Prov
  Brief --> Omit
  Omit -->|Relevant records omitted| Fetch["Fetch cited tickets with full revisions or request the next history page"]
  Fetch --> Conflict
  Branch --> Conflict
  Rev --> Conflict
  Prov --> Conflict
  Conflict -->|yes| Q --> D --> Brief
  Conflict -->|no| Inspect --> Spec --> Plan --> Approve
  Approve -->|changes requested| Spec
  Approve -->|approved| Handoff["Pass approved revision and base commit to implementation"]
```

| Agent needs                    | Where it reads                                                                                         | What it carries forward                                                          |
| ------------------------------ | ------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------- |
| Task state and user feedback   | Board or workspace MCP `ticket_get` using the known task ID                                            | Spec, plan, pending questions, review state, and feature anchor                  |
| Current product knowledge      | `ticket_brief` follows the feature hierarchy and exact revision links                                  | Current requirements and decisions, contradiction alerts, and evidence citations |
| Prior work and omitted context | `ticket_branch_history` with snapshots, followed by `ticket_get` with full revisions for cited tickets | Earlier task feedback, superseded decisions, and original source snapshots       |
| Repository constraints         | Project instructions, affected code, and tests in each repository at the selected base                 | Entry points, scope boundaries, native check commands, and acceptance criteria   |

For a full-suite failure or review request after the checklist is complete, the agent reopens the affected step or adds a scoped corrective step before returning to focused checks. A change to the approved plan returns to approval.

### 2. Implementation, review, and delivery

```mermaid
flowchart TD
  Approved["Approved task revision + base commit"]
  Prepare["sdd:worktree --ticket ... for each affected repository"]
  ReadRules["Read project structure, conventions, AGENTS.md and task brief"]
  Step{"Any pending plan steps?"}
  Code["Read step and acceptance criteria, then edit affected code"]
  Progress["Log the step in progress with ticket_progress_log"]
  Done["Record focused test evidence and mark step complete"]
  Unit["Run focused native test"]
  Green{"Focused test green?"}
  Fix["Record focused-test failure on the active step"]
  Reopen["Reopen the affected step with failure evidence or review feedback"]
  Scope{"Does the next change alter approved behavior or scope?"}
  Change["Create change-request evidence and new task revision"]
  Reapprove["Approval gate for new revision"]
  Snapshot["Record candidate Git commit/tree"]
  Full["Run native regression, typecheck, lint, build, smoke"]
  Pass{"Required checks passed?"}
  Verify["Record passing checks, exact ticket revision, and candidate commit"]
  Failure["Record failed commands and results against the candidate"]
  ReviewRequest["ticket_request_review with verified evidence"]
  Review["User inspects diff, UI and evidence"]
  ReviewChange["Create review-feedback evidence"]
  Confirm["ticket local-review confirmed for verification event"]
  Match{"Does delivery match the approved revision and reviewed commit?"}
  Drift{"Did the ticket revision change?"}
  Deliver["Push the reviewed commit and record PR and pipeline evidence"]
  Next["Feature graph now contains implementation history for future retrieval"]

  Approved --> Prepare --> ReadRules --> Step
  Step -->|Yes| Scope
  Scope -->|Yes| Change --> Reapprove --> Approved
  Scope -->|No| Progress --> Code --> Unit --> Green
  Green -->|No| Fix --> Scope
  Green -->|Yes| Done --> Step
  Step -->|No| Snapshot --> Full --> Pass
  Pass -->|No| Failure --> Reopen --> Scope
  Pass -->|Yes| Verify --> ReviewRequest --> Review
  Review -->|Code changes| ReviewChange --> Reopen
  Review -->|Scope changes| Change
  Review -->|Confirmed| Confirm --> Match
  Match -->|Yes| Deliver --> Next
  Match -->|No| Drift
  Drift -->|Yes| Change
  Drift -->|Git candidate only| Snapshot
```

### What the next agent sees

The team first agreed that every retry creates a fresh export. A later change request asks retries to deduplicate by request key. The accepted decision is a new revision on the same decision ticket. The original answer and decision remain citable for tasks that shipped under the earlier rule.

```mermaid
flowchart LR
  subgraph Current["Current feature context"]
    F["SDD-20 r2 · Feature · Invoice exports"]
    R["SDD-21 r2 · Requirement · Retry contract"]
    D2["SDD-23 r2 · Decision · Deduplicate by request key"]
    T["SDD-31 r3 · Task · Deduplicate retries"]
  end

  subgraph History["Earlier rule and its evidence"]
    OldTask["SDD-25 r2 · Task · Initial retry support"]
    D1["SDD-23 r1 · Decision · Start a fresh export"]
    Q["SDD-24 r1 · Q&A · Original product answer"]
  end

  subgraph Evidence["Why the rule changed and what shipped"]
    C["SDD-30 r1 · Change request"]
    V["SDD-32 r1 · Verification · Commit abc123"]
    U["SDD-33 r1 · Local review · Commit abc123"]
    PR["PR and pipeline recorded on SDD-31"]
  end

  F -->|contains| R
  F -->|contains| D2
  F -->|contains| T
  F -->|earlier task| OldTask
  OldTask -->|cites| D1
  D1 -->|supported_by| Q
  T -->|implements| R
  R -->|supported_by| D2
  D2 -->|supersedes| D1
  D2 -->|responds_to| C
  T -->|verified_by| V
  T -->|reviewed_by| U
  T -->|delivered as| PR
```

- **Capture on the ticket first.** Keep prompts, source excerpts, Q&A, change requests, and review notes on the relevant ticket. Give an input its own ticket when it needs independent revision history, citations, or reuse across tasks. Preserve the original source, author, and capture date when available.
- **Version consequential changes.** Changes to agreed behavior, approved scope, or the execution plan create an immutable revision with an actor, timestamp, and rationale. Progress updates and check results have their own activity history. A Q&A answer provides evidence for a decision.
- **Retrieve before drafting.** The next agent follows the feature and cross-ticket links, reads current requirements and decisions, and retrieves the exact historical revisions cited by earlier work. The brief identifies unresolved contradictions and gaps caused by its byte limit. The agent retrieves omitted records or asks for a decision before writing the affected part of the spec.
- **Keep delivery tied to what was reviewed.** Approval binds to the task revision. Verification and local review bind to that revision and the exact Git candidate. A revised spec returns to approval. Code changes under the same approved scope return to verification and local review. Record the commit and pull request on the task after delivery.

---

## Current ticket-first flow and skill map

Ticket tools own persisted execution and knowledge history. Skills guide agent actions, and Markdown workflow documents describe stages and gates. Skills shown on edges support the destination node. The human performs approval and local review confirmation.

```mermaid
flowchart TD
  A["User prompt, source issue, document, Q&A, change request"] -->|use-sdd-space| B["Find feature or task with ticket_search"]
  B -->|write-product-specs| C["Create or update ticket and preserve provenance"]
  C -->|use-sdd-space| D["ticket_get and ticket_brief"]
  D -->|use-sdd-space| E["Traverse feature descendants, revisions and typed links"]
  E -->|use-sdd-space| F["Read current and cited historical revisions"]
  F -->|clarify-decisions| G{"Contradiction or missing decision?"}
  G -->|yes| H["Ask scoped Q&A and create evidence ticket"]
  H -->|write-product-specs| I["Record decision revision and link responds_to/supported_by"]
  I --> D
  G -->|no| J["Read AGENTS.md, project rules, code and native tests"]
  J -->|task-understanding| K["Write task specification and acceptance criteria"]
  K -->|task-implement| L["Write execution plan on task ticket"]
  L -->|task-implement| M{"Approved exact task revision?"}
  M -->|changes requested| K
  M -->|approved| N["prepare-git-worktrees creates ticket worktree"]
  N -->|task-implement| O["Implement one plan step"]
  O -->|task-implement| P["ticket_progress_log and focused native test"]
  P -->|task-implement| Q{"Focused test passes?"}
  Q -->|no| O
  Q -->|yes| R{"Scope still matches approved revision?"}
  R -->|no| S["clarify-decisions creates change-request evidence"]
  S --> K
  R -->|yes| T["Run regression, typecheck, lint, build and smoke"]
  T -->|task-implement| U["Create verification evidence with ticket revision and Git snapshot"]
  U -->|review-worktree| V["Review complete diff and evidence"]
  V -->|changes| O
  V -->|scope change| K
  V -->|pass| W["Local review exact revision and candidate commit"]
  W -->|review-worktree| X{"Review confirmed?"}
  X -->|no| O
  X -->|yes| Y["Record commit, PR, pipeline and delivery evidence"]
  Y -->|use-sdd-space| Z["Future agent retrieves the same ticket graph and history"]
  Z --> D
```

### Retrieval and budget behavior

Search is feature-scoped lexical ranking shared by workspace MCP, HTTP API, CLI, and graph search. The current graph route selects its first feature. Search has no embeddings or semantic retrieval. Branch expansion currently considers only lexical matches. Its byte counter covers result items and permits one oversized first result. The continuation hint repeats the request. Use exact ticket reads for omitted context. The separate ticket brief packs context with its own omission manifest.

```mermaid
flowchart LR
  Query["Agent or graph UI query"] --> Search["ticket_knowledge_search"]
  Search --> Rank["Rank exact ticket ID, phrase, field tokens, current revision and ticket type"]
  Rank --> Expand["Inspect incident revision links and report linked endpoint IDs"]
  Expand --> Flags["Return contradiction flag, current or historical status and source snapshot"]
  Flags --> Budget["Apply result limit and partial byte accounting"]
  Budget --> Result["Return results, revision IDs, expanded_revision_ids, truncated and next_call"]
  Result -->|more context needed| Next["ticket_get or ticket_branch_history with exact IDs"]
  Next --> Result
```

## The working loop

Ticket activity is visible in the UI. The agent uses workspace MCP to manage tickets, and existing CLI commands remain available to users.

**1. Ask for something.** In an agent session: _"read this issue and plan it"_, _"implement PSS-1421"_, _"write the product docs from these notes"_, _"tell me what this codebase already does"_. The request routes to the workflow that matches.

**2. The agent explores and writes a plan.** It reads the code, asks you anything genuinely ambiguous, and writes an execution plan onto the ticket. It does not write code yet.

**3. You approve.** On the ticket, or:

```bash
pnpm sdd ticket approve <ticket-id> --actor "you"
```

Nothing is implemented before this. Approval applies to **task** tickets — the leaves that get implemented — not to the groups and features above them.

**4. It implements.** Branch, change, verify, with progress written back to the ticket as it goes. The plan stepper follows along.

**5. You review locally.** The agent asks for a local review before it commits anything. Confirm it, or ask for changes — the answer is saved in the ticket for the external agent to read.

```bash
pnpm sdd ticket local-review <ticket-id> --status confirmed
pnpm sdd ticket local-review <ticket-id> --status changes_requested --description "the empty state still shows a spinner"
```

**6. It commits and opens the PR.** Commit hashes, branch, PR number, and pipeline status are all recorded on the ticket, so the ticket is the record of what happened.

**When the agent needs a human decision** it does not guess. It parks the ticket on `hold` and asks, tagged by who can answer — `requirement` (BA, product), `design` (UX), `technical` (tech lead), `operations` (DevOps, PM). Each question is answered where it is asked on the ticket page, and where the question already names its options, they appear as buttons.

```bash
pnpm sdd ticket questions <ticket-id> --category requirement --question 1 --answer "Soft delete, keep 30 days"
```

---

## Workflows

What the agents do is not in the binary. It is seven Markdown documents in `.agents/workflows/`, and you can change every one of them.

| Workflow              | Runs when you ask for                                                                                               |
| --------------------- | ------------------------------------------------------------------------------------------------------------------- |
| `task-planning`       | Implementing a group, feature, task, or an external issue: reads it, explores the code, writes the plan you approve |
| `task-implementation` | The half that writes code: branch, implement, verify, local review, commit, PR                                      |
| `documentation`       | Product documentation from notes you provide                                                                        |
| `codebase-bootstrap`  | Inferring stories from code that already exists                                                                     |
| `design-extraction`   | Capturing the project's visual system into `DESIGN.md`                                                              |
| `clarification`       | Getting an answer only a person can give                                                                            |
| `github-issue-source` | Reading a GitHub issue onto a ticket, and posting questions back to it                                              |

Each document names its stages, the branches between them, the gate where work stops for you (plan approval, local review, ask the user), the base branch, the scope, and the instructions the agent follows in that stage.

Edit them on the **Workflows** page. The **Graph** tab is a node canvas — drag cards to arrange, drag from a port onto another card to connect, fork with branch nodes, call another workflow with workflow nodes. **Stages** is the same thing as a list, and **Document** is the file the agent actually reads. Or just edit the Markdown in your editor; both are the same file.

```bash
pnpm sdd workflows              # every workflow
pnpm sdd workflow task-planning # the document an agent follows
```

A task that is already running keeps following the version it started with. When you change a workflow **in the UI**, the agent checks `workspace_drift` in `ticket_get` and calls `ticket_reload` to reload the changes. Editing the same file in your editor deliberately does not interrupt running work.

---

## Skills

A skill is how an agent discovers what this workspace can do. Each one is a few lines — a name, a description the runtime surfaces, and the workflow it runs:

```markdown
---
name: task-implement
description: Turn SDD Space or external source tickets into approval-ready task tickets, then implement approved tasks.
workflow: task-planning
---

Run `pnpm sdd workflow task-planning` and follow it stage by stage.
```

The steps are not in the skill, so a skill cannot drift from the behaviour you edit on the Workflows page. The bundled skills include `task-implement`, `write-product-specs`, `map-product-features`, `extract-design-system`, `clarify-decisions`, and `use-sdd-space`.

Projects can register connector skills for the capabilities their workflows need. Use `.agents/templates/plugin-skill/` to author a provider.

### Skill marketplace

Skills other people wrote install from any git repository that holds directories with a `SKILL.md`. On the **Skills** page, press **Marketplace**.

Paste either a clone URL or **the link you copied from a folder on GitHub, GitLab, or Bitbucket** — a browse link such as `https://github.com/anthropics/skills/tree/main/skills/frontend-design` is split back into the repository, the branch, and the folder, and the folder is searched instead of the whole repository. That matters when a repository holds a hundred skills and you want one.

The same from the CLI:

```bash
pnpm sdd marketplace add --url https://github.com/anthropics/skills/tree/main/skills/frontend-design
pnpm sdd marketplace browse
pnpm sdd marketplace install --entry skills/frontend-design
pnpm sdd marketplace update --name frontend-design
```

Installing copies the directory into `.agents/skills/` and records where it came from in a `.marketplace.json` beside the `SKILL.md`, so the skill shows its origin on the Skills page and can be updated to the repository's newest commit later.

A checkout is not trusted. An entry path cannot climb out of the repository, symlinks are refused, a skill may bring at most 200 files or 2 MB, nothing is written until the whole tree passes those checks, and a skill you wrote yourself is never replaced without being asked. Cloning runs without a credential prompt, so a private repository needs its credentials already configured for git.

> A new or removed skill is discovered when an agent session **starts**. Restart the agent after installing one. Editing the content of a skill does not need a restart.

---

## Instructions: AGENTS.md and PROJECTS.md

`AGENTS.md` at the workspace root is the standing brief every agent reads: how this workspace works and what the rules are. `PROJECTS.md` is the per-project half — stack, conventions, deployment, anything specific to the thing you are building.

The **Instructions** page shows both side by side as editable Markdown with a live preview, creates `PROJECTS.md` when it is missing, and refuses to overwrite a document that changed on disk after the page loaded.

---

## Security and your data

**It listens on loopback only.** `127.0.0.1` is the default, and binding to anything else is refused outright unless LAN mode and a password of at least twelve characters are configured in workspace settings (`workspace_lan_enabled` and `workspace_password_hash`). With that on, authentication covers workspace API and realtime connections.

**Credentials are encrypted.** API keys are sealed with AES-GCM under a 32-byte master key before they reach the database, and no read API returns a secret.

**The master key is stored outside the workspace**, at `~/.config/sdd-space/master.key` in a directory created with `0700`. It is generated on first use.

- To manage it yourself, set `SDD_MASTER_KEY` (32 bytes, base64 or 64 hex characters) or point `SDD_MASTER_KEY_FILE` at a file.
- **Back it up separately from the database.** The database alone cannot decrypt anything.
- Losing it means re-entering your API keys; nothing else is lost.

**Everything else is one file.** `.sdd-space/workspace.sqlite` holds tickets, history, settings, and the encrypted credentials. To back up, stop the server and copy that file and the master key. To move machines, copy both.

---

## Updating

A newer release is delivered as commits on this repository. From your workspace root:

```bash
pnpm workspace:update --dry-run   # show exactly what would change
pnpm workspace:update             # apply it
```

The updater fetches `origin/main`, checks that it merges cleanly, and merges it into the branch you are on. It then verifies the dependencies and the compiled artifacts.

- **Your edits survive.** Committed changes stay as branch history; uncommitted tracked and untracked files, including your own skills under `.agents/skills/`, are preserved.
- **Your data is untouched.** The database, `node_modules`, and your project source are never modified.
- **Conflicts stop it.** If an incoming change conflicts with a customization of yours, the updater stops _before_ changing anything and tells you which files. `--force` accepts the new version for those files and makes you type `APPLY` first.
- **`.git` is required.** Git history and the remote are the entire update state. If `.git` is missing, clone this repository again.

To change which repository or branch you track:

```bash
pnpm workspace:update --remote upstream --branch stable
pnpm workspace:update --remote-url https://github.com/owner/repository.git
```

---

After updating to the unified SDD CLI, run `pnpm sdd --help` to see the commands. Browser sessions from the previous LAN login use a different cookie name. Sign in again after updating.

## CLI reference

Run any command with `pnpm sdd <command>`. Use `pnpm sdd ticket <command>` for ticket operations and `pnpm sdd --help` for project and run commands. Pass options straight through — do **not** put `--` in front of them.

```bash
pnpm sdd --help              # every command and option
pnpm sdd serve --port 8765   # start the server
```

Reading:

```bash
pnpm sdd ticket list                                          # the board
pnpm sdd ticket get <ticket-id> --json                        # one ticket in full
pnpm sdd ticket events <ticket-id>                            # its history
pnpm sdd ticket activity --limit 50                           # everything, newest first
pnpm sdd ticket smart-search "<query>" --parent-for task --json
pnpm sdd ticket detect-kind "<task request>" --json
```

Moving work along:

```bash
pnpm sdd ticket create --title "<title>" --raw-requirement @notes.md
pnpm sdd ticket approve <ticket-id> --actor "you"
pnpm sdd ticket start <ticket-id> --workflow task-implementation
pnpm sdd ticket progress <ticket-id> --percent 60 --note "API done, UI left"
pnpm sdd ticket local-review <ticket-id> --status confirmed
pnpm sdd ticket review <ticket-id>
pnpm sdd ticket close <ticket-id>
pnpm sdd ticket delete <ticket-id> --cascade
```

Talking to the agent:

```bash
pnpm sdd ticket comment <ticket-id> --comment "use the existing retry helper" --actor user
pnpm sdd ticket questions <ticket-id> --category requirement --questions @questions.md
pnpm sdd ticket questions <ticket-id> --category requirement --question 1 --answer "Soft delete"
pnpm sdd ticket reload <ticket-id>
```

Workspace:

```bash
pnpm sdd skills
pnpm sdd workflows
pnpm sdd workflow <name>
pnpm sdd marketplace browse
```

Any option taking text also takes `@file` to read it from a file, and `--json` is available almost everywhere for machine-readable output.

---

## Environment variables

| Variable              | Effect                                                                                                |
| --------------------- | ----------------------------------------------------------------------------------------------------- |
| `SDD_DB`              | Path to the SQLite file. Default: `<workspace>/.sdd-space/workspace.sqlite`                           |
| `SDD_WORKSPACE`       | Which directory `.agents/` is read from. Default: the nearest ancestor holding `.sdd-space` or `.git` |
| `SDD_MASTER_KEY`      | Supply the credential encryption key yourself. 32 bytes, base64 or 64 hex characters                  |
| `SDD_MASTER_KEY_FILE` | Read the key from this file instead of `~/.config/sdd-space/master.key`                               |

`SDD_WORKSPACE` selects the workspace and its default database. Set `SDD_DB` to override the database path. On upgrade, the CLI can still open existing data and credentials from their previous locations. New workspaces store local data in `.sdd-space/`.

---

## Troubleshooting

**`SyntaxError` or "Cannot find module 'node:sqlite'" on startup**
Node is older than 22.5. Check `node --version` and upgrade.

**Use the ticket namespace when listing tickets**
Drop the `--`. pnpm passes arguments through on its own. Use `pnpm sdd ticket list`.

**`EADDRINUSE` on 8765**
Something else has the port. `pnpm sdd serve --port 9000`, or stop the other process.

**The board is empty but I know I have tickets**
You are in a different workspace than you think. The CLI prints the database path on `serve`; for other commands, check that `.sdd-space/` or `.git` sits where you expect. `SDD_DB` overrides it outright.

**"non-loopback binding requires LAN mode and a configured password"**
You asked it to bind to a public interface. Configure LAN mode and a password in workspace settings (`workspace_lan_enabled` and `workspace_password_hash`) first, or bind to `127.0.0.1`.

**The Skills page shows the agent toggles greyed out**
The `.claude` or `.codex` folder does not exist in the workspace root. `mkdir -p .claude/skills` (or `.codex/skills`) and reload the page.

**The agent does not see a skill I just installed**
An agent lists its skills when its session starts. Restart the agent session. Editing an existing skill's content does not need this.

**Codex prints "failed to clean up stale arg0 temp dirs: Permission denied"**
Harmless, and from Codex itself rather than SDD Space. It is a leftover temp directory owned by another user.

**Codex prints "Ignoring malformed agent role definition: agent role `subagent` must define a description"**
An agent role in your Codex configuration is missing its `description` key. Fix it in `~/.codex/config.toml`; Codex continues without that role in the meantime.

**A run is stuck in progress after the process died**
Inspect the ticket in the ticket detail view or with the ticket history and ticket brief. Expired automatic steps follow the configured retry policy, while interrupted effects can require review.

---

## Getting help

Open an issue on this repository. Include what you ran, what you expected, what happened, your Node version, and the relevant API or MCP tool, never credentials itself.
