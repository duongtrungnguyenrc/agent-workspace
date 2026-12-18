---
name: github-source
description: Fetch GitHub issues as SDD Space source tickets and post blocking questions back to the issue with GitHub CLI.
workflow: github-issue-source
metadata:
  capabilities: requirement-source, clarification-channel
  source-types: github
---

# GitHub Source

## Overview

Import GitHub issue context into SDD Space and deliver confirmed questions through the source issue.

## When to Use

Use this plugin when a source ticket is a GitHub issue: to read the issue into a SDD Space work ticket, and, after the user confirms, to post blocking questions back to the issue.

## How to Use

The readiness checks, the three request paths, and the confirmation gate before posting are the `github-issue-source` workflow, which the team edits in the SDD Space UI:

```bash
pnpm sdd workflow github-issue-source
```

Follow that document stage by stage; it wins over any order implied here.

### Issue references and ticket fields

- Accepted issue references: `https://github.com/<owner>/<repo>/issues/<n>`, `<owner>/<repo>#<n>`, or `#<n>` when the current repository has a GitHub remote.
- For planning intake before a work ticket exists, use the workflow's readiness and issue-read steps. Return the [requirement source contract](../use-sdd-space/references/context-capabilities.md#requirement-source) using `github` for source type and `<owner>/<repo>#<n>` as the stable ID. Include the issue's updated timestamp when available. Leave attachment to the work ticket and the action log to the calling workflow once that ticket exists.
- Source context lands on the SDD Space work ticket through `source_type`, `source_id`, `source_url`, `source_snapshot`, and `source_evidence`. Never create a SDD Space ticket just to mirror an issue.
- Requirement and design questions are the only sections that go to an issue; technical and operations questions go to the channel the user picks.

## How to Verify

- Verify that source fields identify the correct GitHub issue. Label each image or link with its provenance (`issue body`, `comment by <login>`).
- Check that every fetch and post is recorded with `action-log --action-type plugin:github-source`, including `--status failed` when a readiness check fails so the caller can fall back.

## Do and Don’t

- Confirm with the user before posting.
- Do not create, close, or label GitHub issues.
- Keep credentials and private attachment tokens out of SDD Space fields.
