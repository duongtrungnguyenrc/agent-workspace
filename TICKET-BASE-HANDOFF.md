# Temporary handoff: ticket-first knowledge

Tracker: SDD-7. This is a handoff, not implementation approval or verification evidence. The implementation changes below are uncommitted and are not included in this handoff commit.

## Target architecture

Use versioned, linked tickets as the sole source of truth for feature knowledge. Use the `feature` ticket as the anchor for its requirements, decisions, tasks, evidence, implementation changes, and review history. Capture inputs on an existing ticket unless they need independent identity, revision history, or reuse. Use `requirement`, `decision`, and `evidence` alongside `group`, `feature`, and `task`. Documents, Q&A, review feedback, and verification results are evidence; a Q&A transcript does not by itself settle a decision.

An enhancement brief must cite exact ticket revisions, distinguish current knowledge from historical evidence, and surface unresolved contradictions before an agent writes a spec. Retire Workflow Runs without migrating old run data. Keep approval, verification, local review, and delivery gates tied to the approved ticket revision and the Git snapshot being evaluated.

## State at pause

- The working tree adds the ticket taxonomy, parent rules, evidence kinds, immutable knowledge snapshots with original provenance, and exact revision-to-revision links. It also updates the ticket service, CLI, workspace MCP, database schema, and UI ticket types and picker.
- Revision links cover `implements`, `supported_by`, `supersedes`, `contradicts`, and `responds_to`; reads report both directions and whether either endpoint has a newer revision.
- `pnpm.cmd sdd:check` passed after the taxonomy/UI changes, before the later snapshot and revision-link changes. The native ticket brief suite passed four tests after the snapshot changes. The subsequently added test `an enhancement brief retrieves cited feature evidence and flags a conflicting historical version` failed as expected: `brief.branch_context.feature_knowledge` is not implemented. No subsequent full checks or local review were performed.
- SDD-7 remains approved with AC-01 in progress. No implementation commit was made and no tracker update is part of this handoff.

## Remaining work

- [ ] **AC-01: Finish ticket taxonomy and revision-link validation.** Review the uncommitted changes and verify create/update, hierarchy compatibility, immutable provenance, exact link validation, bidirectional reads, and CLI/MCP/UI integration. Verify an existing ticket database upgrades without losing ticket data.
- [ ] **AC-02: Retrieve feature-wide evidence.** Extend `ticket_brief` and reuse `ticket_branch_history`, the existing context collectors, and byte budgeting. Follow the feature anchor across earlier tasks, requirements, decisions, evidence, and review feedback. Return exact citations, cited historical revisions and original provenance, supersession and contradiction links, and explicit truncation when the budget omits context. Start with the existing red test in [ticket-brief.test.ts](./sdd-space/tests/cli/ticket-brief.test.ts): the enhancement must see evidence from an earlier task, its current and historical revisions, the `contradicts` link, and a response within the byte limit.
- [ ] **AC-03: Move gates onto ticket revisions.** Reuse ticket approval and local review mechanisms. Bind approvals, verification evidence, review outcomes, and delivery eligibility to the applicable ticket revision and exact Git snapshot. Test that a changed revision or Git snapshot cannot reuse stale approval or verification evidence.
- [ ] **AC-04: Retire Workflow Runs.** Inventory run and workflow-step references in artifacts, Git worktrees, policy decisions, invariant waivers, and notifications. Replace required dependencies with ticket-owned associations and gates before removing run UI, API, MCP and CLI surfaces, runtime, and run-only storage. Keep independent capabilities and ticket data. Do not migrate old run data. Update the [implementation guide](./sdd-space/docs/implementation-guide.md) and affected contracts and workflows.
- [ ] **Verify before local review.** Rehearse the database upgrade on a copy. Run native focused tests and the documented type/lint checks, workspace regression suite, contract/evaluation suites, production build, and local smoke tests. Attach exact commands, results, and the verified snapshot to SDD-7, then request local review before delivering implementation commits.
