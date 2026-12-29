---
name: use-sdd-space
description: Resolve missing ticket context, evidence or workflow state through workspace MCP.
---

# Use SDD Space

## Overview

Start with the current runtime decision. Preserve the ticket revision, scope and human gates.

## When to Use

Use for a specific ticket operation or missing context. Read only the relevant section.

## How to Use

- **Run** — Follow the [current phase](references/tickets.md#workflow-run) when a checkpoint has a run ID. Use `workflow_run_get` for recovery, `workspace_config_get` for policy and `workflow_run_transition` at phase boundaries. Resume existing assignments from their checkpoint. The ticket-only lifecycle applies outside a bound run.

- **Conflict** — Stop on non-clear checks. Follow [conflict checks](references/knowledge-and-workflow.md#conflict-checks) for recovery and proposal evidence.
- **Assigned** — Reuse the current checkpoint. If absent or stale, call `ticket_assignment_context`. Use injected step changes. Resume a stale native session before retrying. Fetch only needed source, knowledge or allowed skills with the corresponding `ticket_assignment_*` tool. These supplemental reads do not refresh the checkpoint.
- **Unassigned** — Use intake first. Search only for unresolved scope. If details are missing for a known ticket, start with `ticket_brief` at 4096 bytes. Follow relevant omissions or [revision links](references/knowledge-and-workflow.md#retrieve-and-maintain-knowledge).
- **Planning** — Follow [scope, required pages and approval](references/tickets.md#managed-planning-and-execution). A summary cannot satisfy planning evidence.
- **Execution** — Log each step and blocker. Use [lifecycle operations](references/tickets.md#lifecycle) for feedback and review.

## How to Verify

Check exact revisions, pending feedback and unresolved conflicts. Tie results to the verified candidate.

## Do and Don't

Keep tokens private. Respect configured review gates and their recorded decisions. Avoid bulk workflow, graph, history and skill reads when the current stage is sufficient.
