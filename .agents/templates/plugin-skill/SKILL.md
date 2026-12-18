---
name: my-plugin
description: Describe the skill's capability and the situation in which an agent should use it.
---

# My Plugin

## Overview

Describe the skill's purpose, inputs, and expected outcome. For an integration skill, identify the connected system (such as Teams, Slack, Jira, Linear, or an internal API) and what the skill can reach.

At workflow decision points, agents use the installed skills' descriptions to select the ones that fit. Keep the description precise enough for that judgment.

## When to Use

Describe the concrete situations that call for this skill and any boundaries that prevent incorrect selection.

## How to Use

Describe the steps, inputs, outputs, and relevant tools. Link supporting references where they are needed.

Declare the capability names the skill supplies in the frontmatter `metadata.capabilities` as a comma-separated scalar. Requirement-source providers declare supported systems in `metadata.source-types`, for example `notion`. The capability contract and project selection rules are in `.agents/skills/use-sdd-space/references/context-capabilities.md`.

```yaml
metadata:
  capabilities: requirement-source
  source-types: notion
```

### Integration contract (when applicable)

- Requires: <the CLI, webhook, MCP server, or credential this needs, and how to check it responds>.
- Reaches: <which audiences or systems, for example the #product Teams channel>.
- Writes back: results land on the SDD Space ticket, for example `pnpm sdd ticket update <id> --source-snapshot @file` or `pnpm sdd ticket comment <id> --comment "<answer>" --actor user --quiet`.
- Records: every run is logged with `pnpm sdd ticket action-log <id> --action-type plugin:my-plugin --status <triggered|skipped|failed> --url <url> --description "<what happened>" --quiet`, including `failed` so the caller can fall back.

### Workflow (when needed)

When the skill is governed by a workspace workflow, create or select it on the Workflows page and add its name to the skill frontmatter:

```yaml
workflow: my-plugin-flow
```

`github-source` is the reference: its readiness checks, its three request paths, and the confirmation gate before posting all live in the `github-issue-source` workflow.

## How to Verify

Describe the observable checks and evidence that confirm the skill's outcome. For an integration, confirm the selected system responds, verify the result on the intended SDD Space ticket, and check the action log status and URL when available. Report failed readiness checks to the caller.

## Do and Don’t

Describe the skill-specific requirements and actions to avoid. For integrations, store ticket results in SDD Space, confirm with the user before posting to a human channel, and keep credentials and private tokens out of ticket fields.
