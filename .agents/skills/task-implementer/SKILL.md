---
name: task-implementer
description: Turn Vibe Kanban or external source tickets into approval-ready task tickets, then implement approved Vibe Kanban tasks.
workflow: implementation
---

# Task Implementer

Use this when the user asks to implement a Vibe Kanban `group`, `feature`, `task`, or one or more external source tickets.

```bash
pnpm -s vk workflow implementation
```

Read that document and follow it stage by stage: start at its `start` stage, follow each stage's `next`, and at a branch pick the condition that matches. Its gates decide where you stop, its `base_branch` and `implementation_scope` decide where you work, and its stages link to the references they need. The document is edited by the team on the Vibe Kanban Workflows page, so it, not this file, is the authority on what happens.

This skill carries the lookup material the workflow points at: [references/git-workflow.md](references/git-workflow.md) for branch naming, commit and PR contents, the local review gate and the review stance; [references/react-ui-implementation.md](references/react-ui-implementation.md) for approved React UI work; and [references/react-reusable-components.md](references/react-reusable-components.md) when a task creates, extracts, or materially refactors reusable components. Read one only when a stage asks for it.
