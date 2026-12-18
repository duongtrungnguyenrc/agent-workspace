---
name: use-sdd-space
description: Use SDD Space for specification-driven software development grounded in its project Knowledge Graph, context bundles, workflow checkpoints, and verification tools. Apply when planning, implementing, reviewing, or tracing work in an SDD Space project.
metadata:
  short-description: Develop from specifications and project knowledge
---

# Use SDD Space

Use the project's specifications, decisions, rules, invariants and evidence to guide implementation. SDD Space links these through revisioned knowledge and provides tools for retrieving context, resolving uncertainty, reviewing proposed work and verifying delivery.

## Choose the active project and work

- Identify the workspace root and the specific Work Item, workflow run or agent work ticket. Use the supplied reference; search for an existing item before creating another.
- If assigned an SDD workflow run, inspect the current checkpoint and use its pinned Context Bundle, approved revision, available tools and capability policy. For a group, feature or task managed by the workspace ticket service, read its workflow and follow the relevant stage. These records have distinct APIs and approval state.
- Use the repository's configured connectors and credentials. Choose the actual project and actor scope; a missing tool or denied operation is a limitation to record, not a reason to expand privileges.

## Retrieve specification and context

Use SDD MCP tools when the current run exposes them:

| Tool                                  | Use                                                                                          |
| ------------------------------------- | -------------------------------------------------------------------------------------------- |
| `workflow_status`, `workflow_current` | Identify the assigned run, step, ordinal, version and submission authority.                  |
| `space_brief`, `space_rules_for`      | Read the pinned Context Bundle, mandatory inputs, invariants, conflicts and missing context. |
| `space_search`                        | Retrieve ranked project knowledge and exact citations relevant to the current task.          |
| `space_get`                           | Inspect an exact visible knowledge revision.                                                 |
| `space_neighbors`                     | Follow typed relationships to connected requirements, decisions, dependencies and modules.   |
| `artifact_get`, `evidence_get`        | Inspect authorized run artifacts and scoped evidence.                                        |
| `workflow_submit`                     | Submit outputs for the automatic checkpoint assigned to this lease, if available.            |

Read the current bundle before compiling a proposal. Search for relevant entities and follow their typed relationships until the affected scope, constraints and acceptance criteria are clear. Validate citations against the code and source revisions relevant to the work. Preserve supporting and refuting evidence, and distinguish confirmed claims from inferred or proposed ones. A search result is a candidate context item until its relevance and authority are established.

If the run indicates missing or conflicting mandatory context, use its clarification/review checkpoint and provide the concrete conflicting claims, source references and decision needed. Continue independent work when the unresolved decision does not affect it. When sources change, recheck the current bundle and approval before executing.

## From specification to delivery

1. **Define the work.** Use the Work Item and source snapshots as input. Clarify intent, expected behavior, affected components, rules, invariants, acceptance criteria and applicable constraints. Link the proposal to exact evidence and record material assumptions.
2. **Prepare the proposal.** An Agent Ticket should capture the proposed execution plan and verification strategy grounded in retrieved context. Use the actual workflow to submit or stage the proposal. Approval promotes the reviewed revision to an Executable Ticket and binds execution authority to it.
3. **Implement the approved scope.** Work in the configured repository/worktree. Read the current checkpoint and follow its instructions. Use ordinary coding tools for exploration, edits and tests where authorized. If the scope or pinned context changes materially, return to the appropriate review checkpoint.
4. **Verify the result.** Check acceptance criteria and applicable invariants. Record reproducible commands, results, findings, artifact references and the relevant Git commit/diff. Surface failures and request a decision on blockers through the current workflow.
5. **Deliver and maintain knowledge.** Use the delivery review checkpoint and managed Git actions when available. Connect results and decisions to the work item and its evidence through supported operations. Mark work complete according to its actual acceptance and review state.

Use `workflow_submit` only with the current checkpoint's expected output schema and live lease. Trust, policy and approvals are assigned by the engine and the authorized actor. Do not invent a successful review, verification receipt, citation, approval or graph write. An agent observation that may become project knowledge should retain provenance and use the supported confirmation flow.

## CLI and other tools

When MCP is unavailable, use the SDD CLI and authenticated local API for equivalent operations that are supported in the current project. Inspect the actual command help and request schemas before submitting structured data. The local server defaults to loopback port 8765.

- [Knowledge and workflow CLI](references/knowledge-and-workflow.md) — locate the calling surface, import sources, read knowledge, start and review a run, and inspect verified delivery.
- [Ticket and workspace workflow operations](references/tickets.md) — group/feature/task hierarchy, source ticket evidence, planning, approval, questions, progress and local review. Read this for workspace ticket work.

Use CodeGraph for source-code structure and AgentMemory for prior agent context when available. Check those findings against the SDD project knowledge and current repository revision before making specification decisions.
