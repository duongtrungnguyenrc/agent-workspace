---
name: extract-design-system
description: Extract or refresh a project's design language from existing UI source, styles, screenshots, or brand assets and write it in the repository's DESIGN.md format.
workflow: design-extraction
metadata:
  capabilities: design-documentation
---

# Extract Design System

## Overview

Capture the visual design language supported by the existing UI and brand evidence.

## When to Use

Use this when the user asks to infer, collect, extract, refresh, or document a project's visual design system in `DESIGN.md`. The output is a contract describing what the project already does, not a redesign proposal.

## How to Use

Use the current `design-extraction` stage. Call `workspace_workflow_get` with `name: "design-extraction"` if guidance is missing or stale.

Read that document and follow it stage by stage. Use the workflow maintained by the team on the SDD Space Workflows page as the source for execution steps.

This skill carries [references/design-md-format.md](references/design-md-format.md): the `DESIGN.md` frontmatter and body schema, the token rules, and the collection guidance.

## How to Verify

Check that `DESIGN.md` follows the linked schema and that tokens and visual patterns are traceable to source. Label approximations from images.

## Do and Don’t

Preserve the existing schema unless the user requests a replacement. Choose a different design direction only when explicitly requested.
