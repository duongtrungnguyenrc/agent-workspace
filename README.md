# AI Workspace for Software Projects

This is an AI workspace designed to build and manage software projects using an agentic workflow. The goal is to standardize idea generation, project analysis, task creation, implementation, review, and progress tracking in a VS Code + AI assistant environment.

## Overview

This workspace integrates the following core components:

- VS Code + AI agent
- Vibe Kanban for managing tickets, stories, use cases, tasks, and progress
- CodeGraph for understanding project structure and dependencies
- AgentMemory for storing project context and memory
- Editable workflows that define what the agent does, stage by stage, with gates and branches
- Analysis checkpoints that make the agent stop and ask when intent, scope, or risk needs a human decision
- Setup script to standardize the environment for a new project

It is suitable for scenarios such as:

- starting a new software project
- breaking work into use cases and tasks
- managing execution progress with AI
- creating a review/commit/PR workflow aligned with team standards

## Preconditions

Before working in this workspace, ensure the following conditions are enabled or set up:

1. VS Code
   - Enable Auto Tasks / auto-run tasks in VS Code if supported by the project
   - Reload VS Code after the first setup run

2. Git
   - Git is installed on the machine
   - The repository is in the correct workspace you intend to work on

3. Node.js / pnpm
   - Node.js and pnpm are installed to run Vibe Kanban and tools such as CodeGraph and AgentMemory

4. GitHub CLI (if PR creation is needed)
   - `gh` should be installed and authenticated if you need to push code or create a PR

5. AI workflow tools
   - CodeGraph
   - AgentMemory
   - Vibe Kanban

> Note: For the workflow of creating a new project, you must run the setup script before starting work on the actual code.

## Quick Setup

Run the following command from the workspace root:

```bash
chmod +x scripts/setup.sh
./scripts/setup.sh
```

This script will:

- create the configuration folders for AI agents
- create the Vibe Kanban database, keeping an existing one
- check/install CodeGraph
- configure CodeGraph for Claude Code and Codex
- initialize the project index
- check/install AgentMemory
- connect AgentMemory for the relevant environments
- link skill/rules into the workspace
- remind you to reload VS Code so the agents are initialized correctly

After running it, reload VS Code to ensure the agents, tasks, and rules are recognized.

## Updating This Workspace

After a new version is merged into the upstream repository, run the updater from
this workspace root. No workspace path or separate configuration is needed:

```bash
pnpm workspace:update --dry-run
pnpm workspace:update
```

The command fetches `origin/main`, checks whether it can merge cleanly, then
merges it into the branch currently used by this workspace. Committed
customizations remain as branch history. Uncommitted tracked and untracked files,
including additional local skills under `.agents/skills/`, are preserved. Ignored
local data such as the Vibe Kanban database, CodeGraph index, dependencies, and
project source are not touched. Afterward, production dependencies and the
compiled CLI/UI artifacts are verified automatically.

The root `.git` directory is required and must remain in the workspace. Git
history and the configured public remote are the complete update state; no
separate upstream revision files are created. If `.git` is missing or has no
commits, clone the public distribution repository again.

If upstream uses another remote or branch, override them explicitly:

```bash
pnpm workspace:update --remote upstream --branch stable
```

Public workspaces fetch from their existing `origin`. To migrate an older
workspace or change the selected public repository, run:

```bash
pnpm workspace:update --remote-url https://github.com/owner/public-repository.git
```

## Publishing The Compiled Distribution

Merges to `main` run `.github/workflows/publish-public-release.yml`. The workflow
builds Vibe Kanban, packages the CLI/server into a Node.js bundle, and
mirrors only the contents of `vibe-kanban/release/` to a separate public repository.
The public package also includes the default `AGENTS.md`, skills, workflows, and
plugin template used by the workspace. `DESIGN.md`, TypeScript, and React source
files are not included in that repository.

Configure these settings in the private source repository:

- Repository variable `PUBLIC_REPO`: destination in `owner/repository` form.
- Repository secret `PUBLIC_REPO_DEPLOY_KEY`: the complete private half of an
  SSH deploy key. Add its public half to the destination repository with
  **Allow write access** enabled. The legacy secret name `PUBLIC_REPO_TOKEN` is
  still accepted when it contains an SSH private key.

The destination repository may be empty; the first publish creates its `main`
branch. If it already has branches, it must have `main`. Its contents are managed
by the workflow, so files not present in the generated release are removed on the
next publish.

The preflight stops before changing workspace files when upstream conflicts with
committed customizations. Local-only files, skills, workflows, and other user
extensions remain intact.

To deliberately accept the new upstream version for conflicting files, use
`--force`. The updater shows which update will be applied and requires typing
`APPLY` before it changes workspace files. Public defaults win conflicts only for
paths managed by the public repository before or after the update. User-only
files, skills, workflows, and other extensions remain intact:

```bash
pnpm workspace:update --force
```

## Agent Gateway Operations

After `pnpm vk:build`, start Vibe Kanban with `pnpm vk:serve` and open Operations for live token usage, estimated cost, provider health, routes, errors, active agent sessions, and cancellation. Scoped limits and history retention are configured under Settings > Limits & retention.

Provider credentials are encrypted and never returned by read APIs. Configure providers and models in Settings, then use `/v1/models` and `/v1/chat/completions` for OpenAI-compatible clients, the agent panel for interactive Codex/Claude Code sessions, or a ticket detail page to dispatch an approved plan.

Limits can be global or scoped to a provider, model, runtime, or routing policy. Budget and concurrency rejection happens before provider/runtime side effects and writes a redacted audit record. Specialists run read-only by default. Running dispatch leases heartbeat while the child process is alive; a lost worker is cancelled after the lease timeout.

Operational data stays in `.vibe-kanban/vibe-kanban.sqlite`. Before an upgrade, back up this database and the separately stored master key. See `vibe-kanban/docs/gateway-operations.md` for configuration, monitoring, migration, recovery, troubleshooting, and rollback.

## How It Fits Together

The workspace separates product definition from implementation. Vibe Kanban is the
control plane, while CodeGraph and AgentMemory provide codebase and project context.
During analysis and planning, the agent should proceed only when the intent is
clear enough to document or plan. If analysis reveals materially different
interpretations, ticket hierarchies, implementation slices, UX behaviors, data
contracts, integrations, or risk profiles, the agent stops and asks the user
before creating/changing tickets or coding. Minor local assumptions that do not
change product meaning or implementation risk can be recorded in Vibe Kanban and
the work can continue.

```mermaid
flowchart TD
    A[User request] --> B{Request type}

    B -->|Bootstrap stories from existing code| AU[codebase-bootstrap]
    B -->|Product docs from your notes| C[documentation]
    B -->|Capture the visual system| DC[design-extraction]
    B -->|Implement a group, feature, or task| G[implementation]

    AU --> Q{Blocked on a human decision?}
    C --> Q
    DC --> Q
    G --> Q

    Q -->|Yes| CL[clarification] --> H[Ticket on hold until answered]
    Q -->|No| R[Follow the workflow to its end stage]

    H --> R
    R --> VK[(Vibe Kanban ticket holds plan, approval, progress, and trace)]
```

Each box is a Markdown document in `.agents/workflows/`. The stages inside it, their gates, and the branches between them are what the agent actually follows, and you edit them on the Workflows page.

### New project sequence

1. Check the prerequisites: VS Code auto tasks, Git, Node.js, pnpm, and the required tools.
2. Run `./scripts/setup.sh` from the workspace root, then reload VS Code.
3. Create the project under `source/`, or open a separate workspace for it.
4. Add `PROJECTS.md` when the project needs rules of its own. Agents read it before any analysis or implementation.
5. Review the workflows on the Workflows page and adjust the stages, gates, base branch, and scope to how this team works. Everything after this point follows those documents.
6. Ask for what you want: a codebase scan, product documentation from notes, a design contract, or an implementation. The request routes to the matching workflow.
7. Approve the execution plan when the agent asks, review the change locally when it asks again, and let it commit and open the PR.

Vibe Kanban holds the plan, the approval, the progress, and the Git trace throughout, so the ticket is the record of what happened.

## Workspace Structure

```text
.
├── AGENTS.md                 # AI agent workflow and rules
├── DESIGN.md                 # Design rules / UI direction
├── README.md                 # Workspace documentation
├── scripts/
│   └── setup.sh             # AI workspace environment setup
├── source/                  # Project source files
├── vibe-kanban/             # Vibe Kanban core: CLI, local server, React UI, docs
│   ├── cli/                 # CLI entrypoint, parsing, dispatch, output, and domain logic
│   └── server/              # HTTP API, static serving, Socket.IO, and watchers
├── .agents/
│   ├── workflows/          # What the agents do, stage by stage (Markdown)
│   ├── skills/             # Entry points and plugins, with their references
│   └── templates/          # Starting point for a new skill
├── .codex/                  # Codex configuration and skills
├── .claude/                 # Claude Code configuration and skills
├── .vibe-kanban/            # Task and progress database
└── .codegraph/              # Code analysis index and related data
```

## Workflows

What the agents do lives in `.agents/workflows/`, one Markdown document per flow. Each names its stages, the branches between them, the gates where work stops for you, and the instructions the agent follows in each stage. Edit them on the Workflows page of the Vibe Kanban UI, or by hand; agents read them with the CLI.

| Workflow              | Runs when you ask for                                                                                                       |
| --------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| `task-planning`       | Implementing a group, feature, task, or an external source ticket: reads it, explores the code, writes the plan you approve |
| `task-implementation` | The half that writes code: branch, implement, verify, local review, commit, PR                                              |
| `documentation`       | Product documentation from notes you provide                                                                                |
| `codebase-bootstrap`  | Inferring stories from the code that already exists                                                                         |
| `design-extraction`   | Capturing the project's visual system in `DESIGN.md`                                                                        |
| `clarification`       | Getting an answer only a BA, designer, tech lead, or ops owner can give                                                     |
| `github-issue-source` | Reading a GitHub issue onto a ticket, or posting questions back to it                                                       |

Longer lookup material sits next to the skill that owns it and is read only when a stage points at it: the Git and PR mechanics plus the React UI guidance under `task-implementer`, the ticket specification templates and use case writing standard under `documenter`, the `DESIGN.md` schema under `design-collector`. The Vibe Kanban ticket model, the source-ticket contract, and the CLI contract are the `vibe-kanban` skill itself.

```bash
pnpm vk workflows           # every workflow in .agents/workflows/
pnpm vk workflow <name>     # the document an agent follows
pnpm vk reload <task-id>    # after the CLI says you changed the workspace in the UI
```

### How the flows hand off

The handoff order for a new project with code is: setup, optional `design-extraction` for UI projects, an explicit `codebase-bootstrap`, your review, `implementation` task planning, your approval, implementation, local review, commit, PR.

- `documentation` and `codebase-bootstrap` both stop at `group -> feature[]`; they never create task tickets. The difference is the input: material you provide versus code that already exists.
- `task-planning` creates task tickets only when you ask to implement, and always after a fresh scan of the current code, because codebases drift. It hands each approved task to `task-implementation`, so the planning half never writes code and the coding half never plans.
- `clarification` is called by the other three whenever a decision needs a human. It keeps the ticket on `hold` and asks you before sending anything to a channel.
- `design-extraction` produces the `DESIGN.md` contract that `task-implementation` reads before UI work.
- `github-issue-source` is the plugin path for reading a GitHub issue onto a ticket and posting questions back.

## Skills And Plugins

A skill is how an agent discovers what this workspace can do. Each one is a few lines: a name, a description the runtime surfaces, and the workflow it runs. The steps are not in there, so a skill cannot drift from the behavior you edit on the Workflows page.

```markdown
---
name: task-implementer
description: Turn Vibe Kanban or external source tickets into approval-ready task tickets, then implement approved Vibe Kanban tasks.
workflow: implementation
---

Run `pnpm vk workflow implementation` and follow it stage by stage.
```

The same shape covers plugins, the connectors to systems this workspace does not talk to itself, such as Jira, Teams, Slack, or Linear. There is no registry, hook catalog, or manifest schema. At decision points (external source tickets, blocking questions, notifications, code exploration, design context, review, delivery) the workflows look at the installed skills, pick what fits the project and `PROJECTS.md`, and confirm with you before triggering anything that reaches a human channel or external system. `github-source` is the reference example and `.agents/templates/plugin-skill/` is the starting point for a new one.

## Managing skills and workflows from the UI

The Vibe Kanban UI has two workspace pages next to the board:

- **Skills** (`/skills`) lists the skills under `.agents/skills/`, lets you create one from the template, edit its files, choose the workflow it runs, and switch the `.claude/skills` and `.codex/skills` links per agent. A skill that runs a workflow, or that a stage hands off to, is marked as part of the flow and is protected from deletion. Edited content is read the next time an agent uses the plugin; new or removed ones are discovered when an agent session starts, so reload the agent after adding or removing one.
- **Marketplace** (the button on `/skills`) installs skills other people wrote. A marketplace is any git repository holding directories with a `SKILL.md`; point Vibe Kanban at one with its https, ssh, or local path, browse what it offers, and install the ones this project needs. A skill usually lives in a subfolder of a large repository, so the link you copy from a folder on GitHub, GitLab, or Bitbucket works directly: it is split back into the repository to clone, the branch, and the folder inside it, and a source that names a folder is searched from there rather than across the whole repository. A branch name containing a slash cannot be told apart from the folder in such a link, so set it in the branch field when that happens. Installing copies the directory into `.agents/skills/` and records where it came from in a `.marketplace.json` beside the `SKILL.md`, so the skill shows its origin on the Skills page and can be updated to the repository's newest commit later. A skill this workspace wrote is never replaced without being asked, symlinks are refused, and a skill may bring at most 200 files or 2 MB. The same is available from the CLI as `pnpm vk marketplace add|browse|install|update|remove`.
- **Workflows** (`/workflows`) edits the Markdown documents in `.agents/workflows/`. Each defines the stages a task goes through, the branches between them, their gates (plan approval, local review, ask the user), the base branch, the implementation scope, the skills each stage uses, and the full instructions the agent follows in that stage. The **Graph** tab is a node canvas in the spirit of n8n: drag cards to arrange them, drag from a card's port onto another card to connect, use branch nodes to fork the flow (for example "blocked on a human decision?"), and use workflow nodes to run another workflow. A workflow node that returns to a stage calls out and comes back, which is how every flow reaches `clarification`; one that ends hands the ticket over for good, so a planning flow can finish by giving the ticket to an implementation flow. The **Stages** tab is the same workflow as a list, and **Document** shows the file an agent reads. Keep as many workflows as the project needs; a skill runs the one named in its frontmatter and everything else runs the default.

When you change a skill or a workflow, Vibe Kanban reminds you at the top of the page. Adding or removing a skill needs the agent session restarted, because an agent lists its skills when the session starts; editing the content of a skill or a workflow does not, because those are read again on next use. The reminder stays until you dismiss it with "I reloaded the agent", and it also appears for changes made in your editor or pulled from git.

The **Instructions** page (`/instructions`) shows the workspace-root `AGENTS.md` and `PROJECTS.md` side by side as editable Markdown source and a live preview. It can create `PROJECTS.md` when the file is missing, and refuses to overwrite a document that changed on disk after the page loaded.

Agents read the workflow with `pnpm vk workflow` and follow it over the defaults written in skills. Running tasks are not left behind: `start` records which workflow and version a task follows, and when **you change a workflow or skill in this UI** the agent is warned on its next command for that task and told to run `pnpm vk reload <task-id>`, which prints what changed and the current workflow. Editing the same files in your editor or pulling them from git deliberately does not interrupt a task that is already running. The Workflows page lists the tasks that still need a reload.

## Vibe Kanban CLI

Run it through the root `package.json` script (`vk` wraps `node vibe-kanban/cli/index.mjs`; `-s` keeps pnpm from echoing the command so `--quiet` and `--json` output stay clean):

```bash
pnpm vk <command>
pnpm vk:serve   # local server
pnpm vk:dev     # Vite dev server for the UI
pnpm vk:build   # build UI to assets/dist
pnpm vk:check   # tsc --noEmit
```

Useful discovery commands:

```bash
pnpm vk smart-search "<query>" --parent-for task --json
pnpm vk detect-kind "<task request>" --json
pnpm vk activity --limit 50 --json
```

Use `smart-search` when an agent needs related Vibe Kanban context, such as finding a likely parent before linking or implementing a task. Its output includes the detected task kind (`feature`, `bugfix`, `refactor`, `chore`, `docs`, `test`) and a parent suggestion with confidence; the agent confirms both with you before creating a free-form task. Tickets can be removed with `delete <ticket-id> [--cascade]`; the activity log keeps a `ticket.deleted` audit entry.

Pending approval and blocked-question commands:

```bash
pnpm vk comment <task-ticket-id> --comment "<user feedback>" --actor user --quiet
pnpm vk questions <ticket-id> --category requirement --questions @requirement.md --description "Blocked pending BA decision" --quiet
pnpm vk questions <ticket-id> --category requirement --question 1 --answer "<answer>" --actor "<who answered>" --quiet
```

The workspace can also ask the configured model about its own work: a failed run is diagnosed on the run, an execution plan is reviewed before approval, a committed change is reviewed before local review is confirmed, a question can be drafted an answer from the repository, and a workflow is measured from ticket events and advised on. Each one is a suggestion attached to what it is about, and none of them changes anything until a person acts on it. See `vibe-kanban/docs/gateway-operations.md`.

On the ticket page each question is answered where it is asked: the answer box sits under the question itself, and any choice the question already names, such as a parenthetical list or a nested list of options, is offered as a button. Answering there writes exactly what the CLI writes, so an agent reading the ticket sees the same inline answer either way, and the board badges only the questions still waiting on someone. User comments let reviewers give feedback before approving a task. Open questions are classified by audience (`requirement` for BA / Product Owner, `design` for Designer / UX, `technical` for Tech Lead / Developers, `operations` for DevOps / Admin / PM), move the ticket to `hold`, and stay visible with each attributed answer inserted directly below the matching question; the CLI rejects product-facing questions that contain code evidence so each audience receives questions written for them.

## Working Rules

- Use Vibe Kanban as the control plane for stories, tasks, and progress.
- Run `codebase-bootstrap` only when you explicitly ask to infer stories from existing code; `documentation` is for material you provide, and `implementation` only when you ask to implement.
- Change how the agents work by editing the workflows on the Workflows page. That is the one place the behavior lives.
- Do not start coding before the task or execution plan is approved.
- Stop and ask during analysis when multiple intents, hierarchy choices, UX/data/integration decisions, or risk profiles would lead to different tickets or implementation plans.
- When creating a new project, always run setup first.
- Use CodeGraph to understand the project architecture instead of guessing.
- Use AgentMemory to preserve context and reusable rules.
- Keep task scope clear and validate/review before merging.

## Goal of the Workspace

This workspace serves as an AI-driven software development foundation to help you:

- start new projects quickly
- manage progress clearly
- reduce errors caused by missing context
- optimize the workflow from planning to implementation and review

## Getting Started

If you are preparing to build a new project, follow these steps:

```bash
cd /path/to/ai-workspace
./scripts/setup.sh
```

Then open VS Code or reload current windows, enable auto tasks, and begin creating stories/tasks for your project.

## Notes

This workspace is a template/foundation for AI-assisted software development. Depending on the project, you can extend it with additional rules, skills, task flows, or repository-specific configuration.

## Local SDD Engine baseline

Use `pnpm sdd init --root /path/to/workspace` to create a starter configuration, then use `pnpm sdd validate-config --root /path/to/workspace` to check it. See the [SDD baseline guide](vibe-kanban/docs/sdd-baseline.md) for local credentials, workflow commands, verification, and SQLite migration rehearsal.
