# SDD Space contributor instructions

## Before changing the repository

SDD Space is a local-first specification-driven development workspace. Read this file, applicable project instructions, the relevant skill, and the current tracker before editing code.

- For each affected source project, read its required `structure.md` and `conventions.md` from the project rule index at `.agents/project-rules/README.md` before planning, setup, implementation or review. If the index or project files are missing, use [extract-project-characteristics](.agents/skills/extract-project-characteristics/SKILL.md) to create them. Follow their scoped mandatory rules and cite applicable rule IDs in the plan and final verification. Use the documented feature implementation or maintenance entry points to locate the actual precedent, affected boundaries and native tests before editing.
- Preserve unrelated working-tree changes. Inspect `git status --short` before selecting files.
- Use the existing skills and workflows in `.agents/`. Use [task-execution](.agents/skills/task-execution/SKILL.md) to coordinate `task-planning` and `task-implementation`. Use [spec-driven-development](.agents/skills/spec-driven-development/SKILL.md) for specifications and plans and [test-driven-development](.agents/skills/test-driven-development/SKILL.md) for native test design and execution. When delegation is authorized and available, follow [parallel-execution](.agents/skills/task-execution/references/parallel-execution.md) for independent exploration, implementation and verification. Preserve shared contracts and assign clear ownership; the coordinating agent owns integration, progress and review gates.
- Create or update a tracker item before each refactoring slice. Use `sdd-space/docs/workspace-restructure.md` for workspace restructuring. Update the relevant Notion item for other SDD work unless the user directs another tracker.
- Work on the current branch when requested. Keep each slice independently reviewable and reference its tracker item in the commit.
- Record scope, status, verification evidence, open acceptance criteria, and meaningful limitations.

## Scope discipline

Start from a concrete behavior, failure, acceptance criterion, or approved decision. Check existing tickets, code, tests, and project knowledge before creating duplicate work. Keep one problem in each slice.

Preserve public interfaces, persisted data, migration compatibility, and existing callers unless the approved requirement changes them. Name code by responsibility. Do not use `legacy` or `new` as feature, file, interface, or command names.

Use these conventions throughout the repository.

- Product: `SDD Space`
- Source package: `sdd-space`
- Environment variables: `SDD_*`
- Root CLI: `pnpm sdd`
- Ticket lifecycle: `sdd ticket ...`
- Workspace scripts: `sdd:<script>` where applicable
- Displayed ticket identifier: `SDD-<id>`

## Test-driven development

Apply Red–Green–Refactor to every feature, bug fix, behavior change, and refactor.

1. Define one observable behavior and the production break the test should catch.
2. Write the smallest real test using the native framework. For SDD Space, place tests in the module-mirrored source set under `sdd-space/tests/` and extend the existing suite when possible. For source projects, follow their native test layout. Keep executable tests in the target project alongside the implementation in Git. Use hand-derived expected values and real components at their public boundary. Mock only a slow or external dependency whose side effects are understood.
3. Run the test before production code changes. Confirm it fails because the intended behavior is missing or wrong. Fix setup or assertion errors until the failure is meaningful.
4. Implement the smallest production change that makes the test pass. Run the same test and relevant regression tests.
5. Refactor only while tests are green. Run the focused test after each refactoring change.
6. Run the complete documented regression suite before local review. Report every failure by name, including pre-existing failures.

For runtime-managed tickets use the review assignment and `pnpm sdd tdd-check --ticket <id> --input <snapshots.json>`. For standalone verification, use the thin test contract and project-owned polyglot adapter. `pnpm sdd tdd-check --root <final-checkout> --input <execution.json>` must execute native test code on Red, Green, and final Git snapshots. Test inputs, fixtures, configuration, adapter, expected Red assertion, and selected cases must be traceable. A fabricated report, changed assertion, missing case, skipped case, empty suite, runner failure, or inconsistent exit status cannot satisfy verification.

Test documents and workflows by executing their consumer behavior. Do not prove behavior by grepping source text. Add a regression test for every bug fixed. Keep test-only helpers and cleanup in test code.

## SDD workflow

Use the current hook checkpoint first. For a bound run follow the [four phases](.agents/skills/use-sdd-space/references/tickets.md#workflow-run). Read only missing context. Use `workflow_run_get` to recover and `workflow_run_transition` with the current revision and a stable command ID to advance. For tickets without a run use [ticket-only execution](.agents/skills/use-sdd-space/references/tickets.md#ticket-only-execution).

- Intake reads current knowledge and tracked code. Ask about similar requests. Assess group fit and ask whether to link a suitable group or create one. Confirm scope before creating a task.
- SDD saves the spec before the plan. The engine checks `sdd.workspace.json` and applies the configured review gate.
- TDD starts the ticket and provisions the checkout. Use that binding and the assigned scope. Finish each step with verified evidence. If scope or native TDD inputs need revision, call `workflow_run_reopen_sdd`, validate the revised plan with `workflow_plan_validate`, and apply the configured SDD gate before requesting a fresh assignment.
- Deliver publishes the verified commit after the applicable gate, sets `in_review` after PR creation and closes after confirmed merge. Check the final report. Ticket-only review uses `ticket_request_review` and matching human confirmation before delivery.

### Planning

- Use `view: "current"` for knowledge. Stop on non-clear checks and follow [conflict checks](.agents/skills/use-sdd-space/references/knowledge-and-workflow.md#conflict-checks).
For runtime work follow [managed planning and execution](.agents/skills/use-sdd-space/references/tickets.md#managed-planning-and-execution). Complete the planning context read before each content write and refresh it again before approval.

- Read source requirements, parent context, project knowledge, decisions, constraints, current implementation, and existing tests.
- Assign stable IDs to acceptance criteria. Identify the target project's native test path, fixtures, expected Red assertion, regression command, and final evidence.
- Follow the [ticket and plan templates](.agents/skills/spec-driven-development/references/ticket-templates.md) when creating or revising a ticket. Define applicable success, alternative, and exception scenarios with observable outcomes, state changes, and recovery. Identify affected contracts and trace each scoped scenario through acceptance criteria to a plan step and verification case. See the [worked order submission plan](.agents/skills/spec-driven-development/references/order-submission-plan.md) for concrete inputs, outcomes and verification.
- Highlight the **inspected branch and full commit hash per repository** at the top of each implementation plan. On start or resume, [compare the actual checkout with the planning revision](.agents/skills/task-execution/references/git-workflow.md#planning-revision). Record whether the approach still fits. Propose changes and obtain renewed approval for a revised plan before affected work continues.
- Write the specification before the execution plan. Keep top-level checklist items independently verifiable.
- Recheck the current plan at the applicable gate. Wait for human approval when required. Route unresolved product, data, UX, integration, or risk decisions through clarification.

### Implementation

- Establish the base commit and a passing characterization baseline where behavior is being preserved.
- Use the approved scope and current checkpoint. Record progress for each plan item.
- Keep test and production changes in the same reviewable slice. Do not write production code before the intended failing test.
- If implementation and approved plan conflict materially, return to planning or clarification.

### Verification and delivery

- Run focused tests, type checking, linting, build, complete regression suites, and applicable smoke checks.
- Bind evidence to the exact source snapshot, Git commit/diff, configuration revision, test inputs, and trusted executor.
- Run [review-worktree](.agents/skills/review-worktree/SKILL.md) on the verified candidate. Review the complete diff for unrelated changes, tautological assertions, accidental mocks, missing cleanup, and fabricated evidence. Fix confirmed findings within the approved scope, then verify and review the candidate again before requesting local user review.
- When local review is required, present changed files, exact commands, results, limitations, and a reproducible inspection path.
- For a run use the configured Deliver gates. For ticket-only work keep publication behind confirmed local review. Authorized disposable Git snapshots used by managed TDD are verification evidence. Do not claim approval, review, test execution, or delivery that did not occur.

## Repository checks

Run checks relevant to the slice. The standard root sequence is:

```bash
pnpm install --frozen-lockfile
pnpm sdd:check
pnpm --filter sdd-space test:workspace
pnpm sdd:test:contracts
node --test benchmark/run-retrieval.test.mjs
pnpm sdd:build
pnpm sdd:test:local
```

Use `pnpm sdd:build` for the production UI build and `pnpm --filter sdd-space run build:release` for release packaging. Use the project-owned native runner for polyglot tests and retain its real output in verification evidence.

## Tracker and reporting

Keep tracker status truthful. Record exact commands, scope, results, commit or working-tree snapshot, known failures, and remaining acceptance criteria. Close an item only after its acceptance criteria and review gate pass. If an external service, permission, or environment prevents a check, record the limitation and do not convert it into a successful result.

Before declaring work complete, check the diff, tests, documentation links, generated artifacts, and tracker status. Mention meaningful assumptions, unverified checks, and existing failures in the final report.
