---
name: use-sdd-space
description: Use SDD Space for specification-driven software development grounded in its project Knowledge Graph, context bundles, workflow checkpoints, and verification tools. Apply when planning, implementing, reviewing, or tracing work in an SDD Space project.
metadata:
  capabilities: workflow-coordination
  short-description: Develop from specifications and project knowledge
---

# Use SDD Space

## Overview

Use the project's specifications, decisions, rules, invariants and evidence to guide implementation. SDD Space links these through revisioned knowledge and provides tools for retrieving context, resolving uncertainty, reviewing proposed work and verifying delivery.

## When to Use

Use this skill when planning, implementing, reviewing, or tracing work in an SDD Space project.

## How to Use

### Choose the active project and work

- Identify the workspace root and the specific Work Item, workflow run or agent work ticket. Use the supplied reference; search for an existing item before creating another.
- If assigned an SDD workflow run, inspect the current checkpoint and use its pinned Context Bundle, approved revision, available tools and capability policy. For a group, feature or task managed by the workspace ticket service, read its workflow and follow the relevant stage. These records have distinct APIs and approval state.
- Use the repository's configured connectors and credentials. Choose the actual project and actor scope; a missing tool or denied operation is a limitation to record, not a reason to expand privileges.

### Retrieve specification and context

For project intake and planning, connect to the **project MCP** server. For an assigned run, use the **run MCP** tools exposed for the registered checkpoint. Both modes use the same `sdd-mcp` executable.

| Project tool                                                               | Use                                                                                        |
| -------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| `project_status`, `project_diagnostics`                                    | Check project, active configuration, and blocked work.                                     |
| `source_import`, `source_inspect`, `source_changes`                        | Import supplied source text, inspect exact snapshots and review freshness.                 |
| `space_entities`, `space_search`, `space_neighbors`, `space_get`           | Find entities, retrieve knowledge, follow typed relationships and inspect exact revisions. |
| `space_propose_claim`, `space_propose_link`                                | Propose inferred claims or relationships with verified provenance for human review.        |
| `work_item_create`, `proposal_stage`                                       | Create a Work Item or stage a proposal for review.                                         |
| `workflow_start`, `workflow_status`, `workflow_reviews`, `workflow_review` | Start and inspect project runs and review queues.                                          |
| `space_brief`, `context_replay`, `artifact_get`, `evidence_get`            | Read exact context and evidence for review.                                                |

Use these tools directly when the current MCP connection exposes them. Project tools use the configured project and developer session. Approval and trusted verification remain under the responsible reviewer and registered executor.

For run-scoped execution, discover the available tools:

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

### From specification to delivery

1. **Define the work.** Use the Work Item and source snapshots as input. Clarify intent, expected behavior, affected components, rules, invariants, acceptance criteria and applicable constraints. Link the proposal to exact evidence and record material assumptions.
2. **Prepare the proposal.** An Agent Ticket should capture the proposed execution plan and verification strategy grounded in retrieved context. Use the actual workflow to submit or stage the proposal. Approval promotes the reviewed revision to an Executable Ticket and binds execution authority to it.
3. **Implement the approved scope.** Work in the configured repository/worktree. Read the current checkpoint and follow its instructions. Use ordinary coding tools for exploration, edits and tests where authorized. If the scope or pinned context changes materially, return to the appropriate review checkpoint.
4. **Verify the result.** Check acceptance criteria and applicable invariants. Record reproducible commands, results, findings, artifact references and the relevant Git commit/diff. Surface failures and request a decision on blockers through the current workflow.
5. **Deliver and maintain knowledge.** Use the delivery review checkpoint and managed Git actions when available. Connect results and decisions to the work item and its evidence through supported operations. Mark work complete according to its actual acceptance and review state.

### CLI and other tools

Use the MCP tool schemas for agent input. Workspace tickets use a separate local stdio connection (`sdd-mcp --workspace`); project and run MCP tools work with the Engine's project IDs and revisions, not numeric workspace ticket IDs. If the required MCP connection is unavailable, report it and use the CLI only when the user authorizes a fallback. CLI setup, administration and diagnostics remain available to the developer. The local HTTP server defaults to loopback port 8765.

- [Knowledge and workflow tools](references/knowledge-and-workflow.md) — configure project MCP, find the corresponding tool schemas and operate the run.
- [Ticket and workspace workflow operations](references/tickets.md) — group/feature/task hierarchy, source ticket evidence, planning, approval, questions, progress and local review. Read this for workspace ticket work.

Resolve `code-exploration` and `project-memory` through [Context capabilities](references/context-capabilities.md) when the workflow needs them. Check those findings against the SDD project knowledge and current repository revision before making specification decisions.

## How to Verify

Check the delivered changes against the approved revision, current checkpoint, acceptance criteria, and invariants. Record reproducible verification commands, outcomes, evidence references, and the applicable review state. Check citations against their exact revisions.

## Do and Don’t

Use `workflow_submit` only with the current checkpoint's expected output schema and live lease. Trust, policy and approvals are assigned by the engine and the authorized actor. Do not invent a successful review, verification receipt, citation, approval or graph write. An agent observation that may become project knowledge should retain provenance and use the supported confirmation flow.
