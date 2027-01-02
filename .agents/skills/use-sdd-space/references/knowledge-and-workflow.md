# Knowledge and workflow tools

## Connect to workspace MCP

Use `sdd-mcp --workspace` over local stdio with the same `SDD_WORKSPACE` and optional `SDD_DB` as the UI. Inspect `tools/list` for the active schemas. Keep assignment tokens out of prompts and configuration files.

## Retrieve and maintain knowledge

1. Search with `ticket_search` only for unresolved scope. For missing task context read `ticket_brief`, with `view: "current"`. Search matches and inferred links are leads. Verify the exact decision revision and its evidence.
2. Use `ticket_knowledge_search` with `{"id":42,"view":"current","query":"inventory limit","max_bytes":4096}` and `ticket_graph` to follow typed links. For historical content use `ticket_get` with `include_full_revisions: true` or `ticket_branch_history` with `include_snapshots: true`. Preserve the original source and distinguish the latest revision from an approved decision.
3. Capture answers and provenance on the owning ticket. Use `ticket_link_revision` to connect exact revisions. For example, if task 42 owns revision 105 implementing requirement revision 87, submit the following arguments after checking both IDs in the graph.

```json
{"id":42,"from_revision_id":105,"to_revision_id":87,"link_type":"implements"}
```

Verify returned endpoints. Check current scope again after changes.

## Conflict checks

Read `check.state` even when `heads` is empty. For more current excerpts repeat the same query with `cursor`. Restart on stale scope. A clear search alone grants no write access.

- On `resolve-conflict` or an open link, use current search and call `next.tool` with `next.arguments`. For `ticket_conflict_context`, repeat with `offset: next_offset` until null. Join text in order. Compare the linked revisions with both current heads. Call `ticket_conflict_assess` with the original id, conflict_id, scope_digest and an impact description. A supersedes link alone cannot settle the conflict.
- A human outside the agent session selects a current endpoint in a separate terminal, for example `sdd ticket conflict-resolve 42 --conflict-id 3 --scope-digest <digest> --winner 87 --reason "Keep the inventory cap" --json`. Never run this as an agent. Refresh the check and required pages after each decision. For incomplete scope, a retired task or conflicting structured rules without a link, record the blocker and clarify the affected revisions with the owner.
- Before changing a managed specification or plan, complete all planning pages. For every active requirement and decision compare its first populated field in order of specification, raw_requirement and title. Submit the exact proposed fields to `ticket_conflict_assess` before `ticket_update`. With no active constraints the service checks automatically. Quote 8–240 exact characters from each redacted source and proposal (use the whole text for shorter sources). Explain actual compatibility in at least 12 characters. Escalate any doubt. Repeat after scope or candidate changes.

Example for one requirement, revision 87, and a draft task. The next update uses the same specification.

```json
{"id":42,"specification":"Reject orders above 10 units with HTTP 422 before reserving stock.","checks":[{"revision_id":87,"field":"raw_requirement","quote":"Limit each order to 10 units","proposal_quote":"Reject orders above 10 units","outcome":"compatible","reason":"Quantity 10 remains valid and 11 fails before inventory changes."}]}
```

## Run the specification workflow

Reuse current workflow guidance. If missing, use `workspace_workflow_get` for the named workflow. Read the current stage, effective gates and pending feedback. For managed work, follow [scope selection, full document delivery and assignment recovery](tickets.md#managed-planning-and-execution). Search results and brief summaries cannot satisfy the planning context gate.

Use the [worked order submission plan](../../spec-driven-development/references/order-submission-plan.md) to see how concurrent submission, stock rejection and retry behavior map to contracts and executable cases. Adapt the cases to the actual project and inspected Git revision.

## Verification and delivery

For a bound run use [TDD](tickets.md#tdd) and [Deliver](tickets.md#deliver). For ticket-only work, after approval, refresh assignment context at each checkpoint. Log progress per step and record verification against the exact candidate. Inspect `ticket_agent_evidence` for managed execution history. After agent review, request local review through `ticket_request_review` and wait for human confirmation. Repeat affected verification and review if the candidate changes. Record the approved delivery and its outcome in the ticket.
