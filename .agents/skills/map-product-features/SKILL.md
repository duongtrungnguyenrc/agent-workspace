---
name: map-product-features
description: Explicitly scan a project with the project's code-exploration provider to infer feature clusters and create SDD Space group/feature tickets on request.
workflow: codebase-bootstrap
metadata:
  capabilities: product-map-authoring
---

# Map Product Features

## Overview

Use the project's `code-exploration` capability to derive a ticket hierarchy from observed project capabilities.

## When to Use

Use this only when the user explicitly asks to auto-generate, infer, scan, or bootstrap stories from the current project. Never run it implicitly during implementation, bug fixing, or story-writing from material the user provides.

## How to Use

Use the current `codebase-bootstrap` stage. Call `workspace_workflow_get` with `name: "codebase-bootstrap"` if guidance is missing or stale.

Read that document and follow it stage by stage. Use the workflow maintained by the team on the SDD Space Workflows page as the source for execution steps.

## How to Verify

Review the group and feature hierarchy. Return the ticket IDs and main code evidence for each cluster.

## Do and Don’t

Run only on explicit request. Keep implementation, bug fixing, and story writing from supplied materials outside this workflow.
