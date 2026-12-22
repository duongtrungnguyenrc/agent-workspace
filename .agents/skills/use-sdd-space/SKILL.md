---
name: use-sdd-space
description: Retrieve ticket-based context, preserve evidence and coordinate specification, implementation and review through SDD Space workspace MCP.
---

# Use SDD Space

## Overview

Tickets, immutable knowledge revisions, source provenance and exact revision links hold workspace knowledge and execution history.

## When to Use

Use for project intake, planning, implementation, knowledge search and review.

## How to Use

1. Connect to workspace MCP with `node /path/to/sdd-space/sdd/mcp.mjs --workspace`. Set `SDD_WORKSPACE` and `SDD_DB` for the project.
2. Find the existing task or feature with `ticket_search`. Read `ticket_get` and `ticket_brief` before drafting a specification.
3. Call `ticket_knowledge_search` with `id`, `query`, `limit` and `max_bytes`. Search currently ranks lexical matches within the feature. Inspect `ticket_graph` for exact links, current and historical revisions, source provenance and unresolved contradictions. Retrieve omitted records with `ticket_get` using full revisions or `ticket_branch_history` with snapshots.
4. Capture inputs on their existing ticket. Create requirement, decision or evidence tickets when independent history or reuse is needed. Q&A supplies evidence for an explicit decision. Link exact revisions through `ticket_link_revision`.
5. Use task-understanding and write-product-specs to draft the specification before the execution plan. Use clarify-decisions for unresolved product choices. Follow the selected workflow document and wait for approval of the current task revision.
6. Use prepare-git-worktrees and task-implement for implementation. Record checklist progress through `ticket_progress_log`. Run native checks and record their actual output and Git candidate.
7. Run review-worktree, fix findings and verify again. Request human review with `ticket_request_review`. Record delivery against the confirmed candidate.

## How to Verify

Validate citations against exact revisions. Check unresolved contradictions and truncation. Search byte accounting currently permits an oversized first result and provides a repeated-request continuation hint. Fetch individual records when further context is needed. Report actual test execution and review status.

## Do and Don't

Keep credentials out of evidence. Record stakeholder attribution and original source snapshots. Use the project-owned capability bindings for external sources. Approval and local-review confirmation belong to the human reviewer.
