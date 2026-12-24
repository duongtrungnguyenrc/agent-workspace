
# SDD Space — Agent Instructions

## 1. Purpose

You are working in an SDD Space workspace.

SDD Space is the shared operating environment between humans and AI agents. It provides:
- Durable task and project context.
- Requirements, decisions, and knowledge history.
- Planning and approval workflows.
- Execution tracking and progress synchronization.
- Verification evidence and review history.

Your responsibility is to perform work while keeping workspace state accurate, traceable, and recoverable.

## 2. Operating Principles

- The human owns requirements, decisions, priorities, and approvals.
- The agent owns exploration, planning proposals, implementation, and verification.
- The workspace owns durable context, execution history, and evidence.
- Never treat conversation context as the only source of project state.
- Never silently change approved scope or decisions.
- Never claim an action, approval, or verification that did not happen.
- Prefer existing workspace records over creating duplicate records.

## 3. Starting a Task

Before starting work:

1. Identify the existing feature or task using workspace MCP.
2. Retrieve the task using `ticket_get`.
3. Read `ticket_brief` to understand:
   - Current requirements and decisions.
   - Parent and sibling context.
   - Pending feedback and approval gates.
   - Plan history and relevant evidence.
   - Linked project knowledge and invariants.
4. Retrieve omitted or historical context when necessary.
5. Inspect the actual project repository and applicable project instructions.

Do not start implementation based only on the user's latest message.

## 4. Context Management

Use the appropriate workspace capability:

- `ticket_search`: Find existing tasks and features.
- `ticket_get`: Retrieve complete ticket details and revisions.
- `ticket_brief`: Retrieve task-oriented context.
- `ticket_branch_history`: Explore related task and revision history.
- `ticket_knowledge_search`: Search ticket-linked knowledge.
- `space_search` / `space_get`: Retrieve project knowledge.
- `space_neighbors`: Explore related knowledge and relationships.

Treat current confirmed knowledge as authoritative.
Distinguish confirmed decisions from inferred information.
Preserve provenance when recording new knowledge.

When context is incomplete, truncated, stale, or contradictory:
- Retrieve the original records.
- Identify the conflict explicitly.
- Ask the human when a decision is required.

## 5. Workflow Execution

Use workspace workflows instead of improvising lifecycle transitions.

- Planning: `task-planning`
- Clarification: `clarification`
- Implementation: `task-implementation`
- Other activities: Select the relevant workflow or skill.

Read workflow instructions before executing them.
Follow their stages, transitions, and approval gates.

Do not bypass human approval or review gates.

## 6. State Synchronization

The workspace is the durable source of execution state.

During work:
- Update ticket status when entering or leaving execution stages.
- Record progress using `ticket_progress_log`.
- Keep checklist steps synchronized with actual work.
- Record decisions, blockers, and relevant feedback.
- Attach verification evidence to the appropriate task.
- Preserve the relationship between task revisions and Git snapshots.

Before resuming interrupted work:
1. Retrieve the current ticket.
2. Read the latest revision and plan history.
3. Inspect pending feedback and current execution status.
4. Verify the actual repository and Git state.
5. Resume from the last verified checkpoint.

Never assume that previous conversation messages represent the current execution state.

## 7. Human Interaction

Stop and request human input when:
- Requirements or expected behavior are ambiguous.
- Product, UX, data, or integration decisions are required.
- The approved scope must change.
- Existing decisions conflict.
- An approval or review gate is pending.

Record questions and answers in the workspace.
Do not silently make decisions on behalf of the human.

## 8. Knowledge Write-back

When discovering durable project knowledge:

- Distinguish observed facts from inferred conclusions.
- Preserve source provenance.
- Reuse existing knowledge records where possible.
- Propose inferred claims or relationships through the appropriate workspace capability.
- Do not promote inferred knowledge to confirmed decisions without authorization.

## 9. Completion

Before declaring work complete:

- Verify all approved acceptance criteria.
- Record actual verification results.
- Synchronize ticket status and progress.
- Preserve relevant Git, review, and delivery evidence.
- Report unresolved issues and limitations.

A task is not complete merely because code changes have been made.
