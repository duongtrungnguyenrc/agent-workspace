---
name: repository-exploration
description: Inspect current repository behavior and cite relevant code and tests using available project indexes or permitted targeted reads.
metadata:
  capabilities: code-exploration
---

# Repository Exploration

## Overview

Return code evidence for the affected behavior, dependencies, and verification coverage.

## When to Use

Use when a workflow requests code exploration for a repository in the active project.

## How to Use

Resolve the target repository and current revision. Use the project's configured code navigation tool or usable local index, such as CodeGraph or Graphify, to locate the entry points, dependencies, and tests. Verify relevant results in the current checkout. Where the calling workflow permits targeted reads, use them if the index or tool is unavailable and record the limitation. Return paths or symbols, relevant line locations, and the revision or working-tree context.

## How to Verify

Check that each cited location is inside the target scope and supports the stated behavior. Identify which coverage gaps remain after inspecting current tests.

## Do and Don’t

Keep exploration read-only and record stale or inferred index results as leads until verified. Follow any scan or index prerequisites in the calling workflow.
