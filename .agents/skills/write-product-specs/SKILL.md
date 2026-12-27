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

Call `workspace_workflow_get` with `name: "documentation"`.

Read that document and follow it stage by stage. Use the workflow maintained by the team on the SDD Space Workflows page as the source for execution steps.

This skill carries [references/ticket-templates.md](references/ticket-templates.md): the `group`, `feature`, and `task` specification shapes, the execution plan shape, and the use case writing standard. The `codebase-bootstrap` workflow uses the same file. See the [worked order submission plan](references/order-submission-plan.md) for concrete inputs, outcomes and verification.

## How to Verify

Read back the affected tickets. Check hierarchy and parent links. Apply the linked scenario and contract writing standard to confirm that success, valid alternatives, and exceptions have observable outcomes and traceable acceptance criteria.

## Do and Don’t

Use `map-product-features` to infer stories from existing code. Keep product documentation in ticket specifications and follow the workflow’s scope for tasks and execution plans.
