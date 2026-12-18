---
name: sdd-space-knowledge
description: Retrieve SDD Space project rules, approved decisions, and requirement relationships with revision references.
metadata:
  capabilities: project-knowledge
---

# SDD Space Knowledge

## Overview

Return the applicable knowledge graph claims and their provenance for the active project.

## When to Use

Use when a workflow requests project knowledge from SDD Space.

## How to Use

Use the configured project MCP or the assigned run MCP described in [Knowledge and workflow tools](../use-sdd-space/references/knowledge-and-workflow.md). For an assigned run, start from the pinned Context Bundle and approved revision. Retrieve relevant rules, invariants, decisions, requirements and their relationships. Return each finding with its exact visible revision, evidence, and confirmation state. Report missing mandatory context to the caller.

## How to Verify

Check the project and work scope, confirm each citation resolves, and verify required knowledge against the active run's policy and pinned revision.

## Do and Don’t

Honor the actual MCP scope. Keep advisory and inferred results labeled and leave changes to graph knowledge to the applicable confirmation workflow.
