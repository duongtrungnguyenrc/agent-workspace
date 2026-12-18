---
name: agentmemory-provider
description: Retrieve project-scoped AgentMemory observations and source pointers for SDD Space planning.
metadata:
  capabilities: project-memory
---

# AgentMemory Provider

## Overview

Find relevant historical implementation decisions and observations with their provenance.

## When to Use

Use when a workflow requests project memory and an authorized AgentMemory connection is available.

## How to Use

Use the installed AgentMemory retrieval tools. Read their actual tool schemas and query with the project, ticket or feature, and affected component. Return the relevant observation, its date or revision when available, and links or identifiers for the underlying evidence. If project scope cannot be verified, omit the observation. If the provider is unavailable, report that limitation to the caller.

## How to Verify

Check each result belongs to the active project and relates to the task. Recheck claims that affect a decision against current code or the applicable approved source.

## Do and Don’t

Keep retrieval read-only. Treat prior observations as historical context and carry uncertainty forward when the evidence is stale or incomplete.
