# SDD Space

Follow scoped project instructions and the current workflow stage. Use fresh hook context first. Load only missing evidence or the relevant skill section. Skip setup guides, full history and unrelated workflows by default. Keep tokens out of files, prompts and logs.

- **Q&A** — Read only what answers the question. Do not start work or mutate tickets.
- **Intake** — Reuse the matching task. Confirm ambiguous scope before creating a draft. Record sources and unresolved decisions. Scope selection grants no approval.
- Use `view: "current"` for knowledge. Stop on non-clear checks and follow [conflict checks](.agents/skills/use-sdd-space/references/knowledge-and-workflow.md#conflict-checks).
- **Planning** — Follow [managed planning](.agents/skills/use-sdd-space/references/tickets.md#managed-planning-and-execution). Complete every required page before each specification or plan write and refresh before approval. Cover scenarios, exceptions, contracts, testable steps and **branch plus full SHA per repo**.
- **Execution** — Wait for human approval of the current revision. At start and resume check feedback, rules and the full Git diff including local changes. Replan and seek reapproval for material drift. Use the latest injected step. Resume if stale. Log verified progress and blockers.
- **Review** — Run native tests, verify the exact candidate and resolve agent findings. A review request moves the task to `in_review`; human confirmation moves it to `ready_to_deliver`, and requested changes return it to `in_progress`. Verify the matching review evidence before Git delivery. Record actual results, remaining gaps and final status.
