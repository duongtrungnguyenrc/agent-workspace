---
name: delegate-parallel-tasks
description: Coordinate independent project exploration, implementation and verification tasks using parallel agents when their dependencies and state permit concurrent work.
metadata:
  capabilities: parallel-execution
---

# Delegate Parallel Tasks

## Overview

A coordinating agent plans and integrates work across focused agents using isolated task context. The parent remains responsible for the approved outcome, shared contracts, ticket progress, verification, and delivery.

## When to Use

Use when delegation is authorized, agent tools are available, and two or more substantial work packages can proceed independently. In SDD workflows this includes separate repository or module exploration, feature or maintenance slices with stable contracts, and independent test or review investigations. For small tasks, closely coupled changes, unavailable agents or shared mutable resources, execute the affected work sequentially and continue other eligible work.

## How to Use

### 1. Identify dependencies and ownership

Read the available project-rule files and task context. During extraction or initial exploration, give agents provisional read-only scopes using the applicable existing instructions, source revision and requested outcome. Group work by responsibility and observable acceptance criteria. Identify each group's inputs, outputs, prerequisites, source/test files, shared contracts and mutable resources (including database, ports, generated files, dependency installs, Git index and ticket records).

Run read-only investigations concurrently when they can use the same pinned source snapshot. For implementation, agree on shared interfaces, schemas and registration boundaries before dispatching independent work packages against those contracts. Assign one owner to each shared change and its test inputs or adapter configuration. Schedule shared behavioral changes with their own Red–Green cycle according to actual prerequisites, including wiring that depends on the completed packages. For cross-repository dependencies, make the agreed dependency revision or built artifact available to each consumer checkout, verify actual resolution before dispatch, and record it in verification evidence. If it changes materially, revalidate affected packages. Distinct files can still depend on the same behavior or resources; schedule by actual dependencies and use separate checkouts or test resources when required.

In planning, map exploration findings and independent implementation packages to the execution-plan checklist when drafting it, and record dependencies and verification. In implementation, use the approved plan and available acceptance criteria. If splitting work materially changes scope or acceptance, return to planning. Operational scheduling within the approved scope can be adjusted by the coordinator.

### 2. Dispatch focused agents

Give each agent a self-contained assignment. Use isolated context when supported by the host. Include:

- Objective, task or checklist ID, acceptance criterion and operation type (exploration, implementation, verification).
- Relevant requirements, approved decisions, exact checkout and base revision, applicable structure/convention files and rule IDs, working example and test paths.
- Inputs, dependencies and stable contracts; allowed write paths, read scope and resource ownership. Identify the coordinator-owned shared files and decisions.
- Native verification commands, expected Red assertion or characterization baseline for code changes, and observable completion conditions.
- Expected response with evidence, changed files, commands/results, checkpoint identifiers where applicable, limitations and blockers.

Read-only agents return findings and proposed changes. For coding agents, use the actual approved checkout and the project's native TDD guidance. Agents follow the same rules and gates as the parent. Report a dependency or conflict promptly and wait for the affected assignment while independent work continues.

Use the host's available agent dispatch mechanism to start independent packages before waiting for their results, respecting available concurrency. Dispatch dependent packages after their prerequisites are integrated and verified. Keep the coordinating agent's own work scoped to non-overlapping domains.

### 3. Integrate and verify

The coordinator owns ticket specification/plan updates, approval and review transitions, progress records, shared registration, integration and delivery. Agents return evidence for the coordinator, unless assigned a distinct already-approved ticket with its own workflow.

Review returned diffs and source citations; verify ownership and compatibility with the pinned inputs. Reconcile discoveries or necessary shared changes before subsequent packages start. Integrate only verified changes. Re-run focused checks on the integrated candidate, then execute complete project regression and cross-boundary acceptance checks. Preserve each package's Red/Green evidence for final managed verification. For concurrent same-repository TDD cycles, use isolated disposable verification worktrees with separate indexes and a clean common base. The coordinator integrates their histories into an authorized, clean verification candidate descending from each Green checkpoint, then replays each cycle against that candidate. Follow [Test-driven Implementation](../implement-tickets/references/test-driven-implementation.md) for test fingerprints and evidence binding. Review gates apply to delivery commits and publication.

## How to Verify

Check each accepted package against its requested scope, rule IDs, acceptance criteria and real native results. Confirm all prerequisites completed and shared boundaries agree on the integrated candidate. Report blocked or incomplete packages and any test failures. Mark checklist steps complete only after their evidence is verified; finish the task through its existing review workflow.

## Do and Don't

Delegate independent work within authorization and actual tool availability. Preserve the approved specification and shared contracts. The coordinator integrates findings and owns decisions that affect multiple packages. Use existing task and ticket records for traceability.
