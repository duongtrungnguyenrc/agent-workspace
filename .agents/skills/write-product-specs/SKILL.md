---
name: write-product-specs
description: Create and update product group (user story) and feature (use case) tickets and work-ticket documentation directly in SDD Space.
workflow: documentation
metadata:
  capabilities: specification-authoring
---

# Write Product Specifications

## Overview

Turn supplied product material into SDD Space ticket specifications.

## When to Use

Use this when the user asks to create, organize, or update product documentation, user stories, use cases, scenarios, requirements, or acceptance criteria from material they provide. To infer stories from code that already exists, use `map-product-features` instead.

## How to Use

For product documentation, follow `documentation`. When called by task planning or bootstrap, stay in the calling stage. Fetch `workspace_workflow_get` only for missing or stale stage guidance. For a bound SDD run, use the [SDD phase](../use-sdd-space/references/tickets.md#sdd) for scope confirmation, separate writes and the configured gate.

For implementation planning, follow the [execution plan structure](references/ticket-templates.md#task-execution-plan) of current SDD Space tasks. Preserve the revision table, dependencies, coverage matrix, project checklist and native TDD input.

This skill carries [references/ticket-templates.md](references/ticket-templates.md): the `group`, `feature`, and `task` specification shapes, the execution plan shape, and the use case writing standard. The `codebase-bootstrap` workflow uses the same file. See the [worked order submission plan](references/order-submission-plan.md) for concrete inputs, outcomes and verification.

## How to Verify

Read back the affected tickets. Check hierarchy and parent links. Apply the linked scenario and contract writing standard to confirm that success, valid alternatives, and exceptions have observable outcomes and traceable acceptance criteria.

## Do and Don’t

Use `map-product-features` to infer stories from existing code. Keep product documentation in ticket specifications and follow the workflow’s scope for tasks and execution plans.
