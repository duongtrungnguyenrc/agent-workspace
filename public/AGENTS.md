# SDD Space

Follow scoped project instructions and the current workflow stage. Use fresh hook context first. Load only missing evidence or the relevant skill section. Skip setup guides, full history and unrelated workflows by default. Keep tokens out of files, prompts and logs.

- **Q&A** — Read only what answers the question. Do not start work or mutate tickets.
- **Workflow run** — Follow the [current phase](.agents/skills/use-sdd-space/references/tickets.md#workflow-run). Use `workflow_run_get` to recover, `workspace_config_get` for policy and `workflow_run_transition` with the current revision and stable command ID at phase boundaries.
- **Intake** — Resume matching work. For a fresh request read engine state, current knowledge and tracked code. Ask about similar requests. Assess group fit and ask whether to link a suitable group or create one. Confirm scope before creating the task.
- **SDD** — Compare the request, graph, exact revisions and code. Resolve [conflicts](.agents/skills/use-sdd-space/references/knowledge-and-workflow.md#conflict-checks) with the user. Read all planning pages before each write and refresh before the gate. Save the spec first, then the plan with scope, acceptance IDs, dependencies, tests and full Git revision.
- **TDD** — Use the engine-provisioned worktree. Check drift and feedback on resume. Run native Red–Green–Refactor, verify each step and the integrated candidate, then review and fix findings.
- **Deliver** — Wait on enabled local and PR reviews. Let the engine publish the verified commit, set `in_review` after PR creation and close after confirmed merge. Reload the checkpoint on rejection or retry. Report actual results and limitations.
- **Ticket without a run** — Follow [ticket-only execution](.agents/skills/use-sdd-space/references/tickets.md#ticket-only-execution), including the matching human review before delivery.
