# Parallel Execution

## Overview

A coordinating agent plans and integrates work across focused agents using isolated task context. The parent remains responsible for the approved outcome, shared contracts, ticket progress, verification, and delivery.

## When to Use

Use when delegation is authorized and agent tools are available. In managed TDD an eligible scoped task can go to one worker even when it is the only task ready. For tightly coupled changes, unavailable agents or shared mutable resources, run the affected work sequentially while continuing independent eligible work.

## Agent Roles

Each sub-agent has one role, one objective and an explicit boundary. It works only from what its assignment gives it or allows it to read.

Read [Isolation and dispatch](parallel-execution/dispatch-protocol.md) before the first spawn, then only the reference for each role you dispatch.

| Role     | Sole focus                                      | May change           | Returns                     | Reference                                         |
| -------- | ----------------------------------------------- | -------------------- | --------------------------- | ------------------------------------------------- |
| Research | What is true                                    | Nothing              | Cited answers               | [research-agent.md](parallel-execution/research-agent.md) |
| Planning | How to divide and order the work                | Nothing              | Proposed plan               | [planning-agent.md](parallel-execution/planning-agent.md) |
| Coding   | Making one package meet its acceptance criteria | Assigned write scope | Diff and Red/Green evidence | [coding-agent.md](parallel-execution/coding-agent.md)     |
| Review   | Where the candidate fails                       | Nothing              | Findings and verdict        | [review-agent.md](parallel-execution/review-agent.md)     |

A sub-agent never switches roles. Work belonging to another role is reported to the coordinator. The usual order is research → planning → coding → review; skip roles the task does not need.

## How to Use

### 1. Identify dependencies and ownership

Read the available project-rule files and task context. During extraction or initial exploration, give agents provisional read-only scopes using the applicable existing instructions, source revision and requested outcome. Group work by responsibility and observable acceptance criteria. Identify each group's inputs, outputs, prerequisites, source/test files, shared contracts and mutable resources (including database, ports, generated files, dependency installs, Git index and ticket records).

Run read-only investigations concurrently when they can use the same pinned source snapshot. For implementation, agree on shared interfaces, schemas and registration boundaries before dispatching independent work packages against those contracts. Assign one owner to each shared change and its test inputs or adapter configuration. Schedule shared behavioral changes with their own Red–Green cycle according to actual prerequisites, including wiring that depends on the completed packages. For cross-repository dependencies, make the agreed dependency revision or built artifact available to each consumer checkout, verify actual resolution before dispatch, and record it in verification evidence. If it changes materially, revalidate affected packages. Distinct files can still depend on the same behavior or resources; schedule by actual dependencies and use separate checkouts or test resources when required.

In planning, map exploration findings and independent implementation packages to the execution-plan checklist when drafting it, and record dependencies and verification. In implementation, use the approved plan and available acceptance criteria. If splitting work materially changes scope or acceptance, return to planning. Operational scheduling within the approved scope can be adjusted by the coordinator.

### 2. Dispatch focused agents

In the SDD phase, use the native planning role for a read-only proposal when delegation is authorized. Select `sdd_planner` in Codex, `sdd-space-runtime:sdd-planner` in the Claude Code plugin, or `sdd-planner` in workspace Claude Code, Copilot CLI and Antigravity. Give it the scoped context and ticket template. It uses [Task Understanding](../../task-understanding/SKILL.md) to reconcile evidence, [Spec-Driven Development](../../spec-driven-development/SKILL.md#implementation-planning) and the design section of [TDD](../../test-driven-development/SKILL.md#design-verification). Save and validate its proposal as the coordinator and apply the configured gate before starting implementation.

For a bound TDD run, use `run_id` and `expected_revision` with `workflow_parallel_execute` when `parallel.command` is configured. Otherwise use `workflow_parallel_prepare` for host dispatch. Give each worker only its returned task, scoped rules and interfaces. The assignment's `feature_context` supplies excerpts for the selected acceptance IDs and contracts, plus the approved feature revision. Fetch further details from that revision only when the task needs them. Submit the clean child commit with `workflow_parallel_integrate` using the same run fields plus `step_id`, `commit` and, for a subproject task, `snapshots: { red, green }`. The runtime verifies the snapshots before merging. After integrating a task, prepare again and dispatch newly eligible tasks while unrelated workers continue. Track each returned `agent_id` so a repeated preparation resumes or recognizes an already running worker. If no worker is available, run one assignment at a time in its checkout and submit the same evidence. Inspect failed worktrees before retrying, then verify the integrated parent through managed TDD after every task is integrated.

For native TDD dispatch, start a separate implementer using `sdd_tdd_worker` in Codex, `sdd-space-runtime:sdd-tdd-worker` in the Claude Code plugin, or `sdd-tdd-worker` in workspace Claude Code, Copilot CLI and Antigravity. The harness profile declares or references `test-driven-development` for the worker. Pass the SDD workspace root and exact prepared task, including its checkout and base commit. Use that checkout and avoid host modes that allocate another worktree. If the worker cannot use the prepared checkout under current permissions, resolve the constraint or follow the sequential assignment path without changing the approval or verification gates.

Start the native worker prompt with the exact `prompt_header` returned in its scoped assignment. Start a fresh context for the worker, with `fork_context: false` in Codex. The prompt hook then loads the approved worker assignment. Continue to pass the scoped assignment in the prompt for hosts without that hook.

For other assignments follow the dispatch protocol below.

Give each agent a self-contained assignment built from the [assignment template](parallel-execution/dispatch-protocol.md#assignment-template) plus the role reference. Use isolated context when supported by the host. Agents follow the same rules and gates as the parent. Report a dependency or conflict promptly and wait for the affected assignment while independent work continues.

Use the host's available agent dispatch mechanism to start independent packages before waiting for their results, respecting available concurrency. Dispatch dependent packages after their prerequisites are integrated and verified. Keep the coordinating agent's own work scoped to non-overlapping domains.

### 3. Integrate and verify

The coordinator owns ticket specification/plan updates, approval and review transitions, progress records, shared registration, integration and delivery. Agents return evidence for the coordinator, unless assigned a distinct already-approved ticket with its own workflow.

Review returned diffs and source citations; verify ownership and compatibility with the pinned inputs. Reconcile discoveries or necessary shared changes before subsequent packages start. Integrate only verified changes. Re-run focused checks on the integrated candidate, then execute complete project regression and cross-boundary acceptance checks. Preserve each package's Red/Green evidence for final managed verification. For ticket-only concurrent same-repository TDD cycles, use isolated disposable verification worktrees with separate indexes and a clean common base. The coordinator integrates their histories into an authorized, clean verification candidate descending from each Green checkpoint, then replays each cycle against that candidate. Follow [Test-driven Implementation](../../test-driven-development/references/native-verification.md) for test fingerprints and evidence binding. Review gates apply to delivery commits and publication.

## How to Verify

Check each accepted package against its requested scope, rule IDs, acceptance criteria and real native results. Confirm all prerequisites completed and shared boundaries agree on the integrated candidate. Report blocked or incomplete packages and any test failures. Mark checklist steps complete only after their evidence is verified; finish the task through its existing review workflow.

## Do and Don't

Delegate independent work within authorization and actual tool availability. Preserve the approved specification and shared contracts. The coordinator integrates findings and owns decisions that affect multiple packages. Use existing task and ticket records for traceability.
