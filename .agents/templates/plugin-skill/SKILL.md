---
name: my-plugin
description: Describe the skill's capability and the situation in which an agent should use it.
---

# My Plugin

## Overview

Describe the skill's purpose, inputs, and expected outcome. For an integration skill, identify the source or channel class it can reach and the scope it supports. Keep the specific provider in the skill metadata and project binding, not in a shared workflow's instructions.

At workflow decision points, agents use the installed skills' descriptions to select the ones that fit. Keep the description precise enough for that judgment.

## When to Use

Describe the concrete situations that call for this skill and any boundaries that prevent incorrect selection.

## How to Use

Describe the steps, inputs, outputs, and relevant tools. Link supporting references where they are needed. For source-project work, read and follow both mandatory rule documents registered for the project in `.agents/project-rules/README.md`. Use the relevant feature implementation or maintenance entry points and referenced source examples.

Declare the capability names the skill supplies in the frontmatter `metadata.capabilities` as a comma-separated scalar. Providers that vary by source or channel declare their supported classes in `metadata.source-types`. The capability contract and project selection rules are in `.agents/skills/use-sdd-space/references/context-capabilities.md`.

```yaml
metadata:
  capabilities: <capability-name>
  source-types: <source-or-channel-class>
```

### Integration contract (when applicable)

- Requires: <the CLI, webhook, MCP server, or credential this needs, and how to check it responds>.
- Reaches: <which audiences or systems, for example the project's product discussion channel>.
- Writes back: results land on the SDD Space ticket using `ticket_update` with `id` and `source_snapshot`, or `ticket_comment` with `id` and `comment`.
- Records: every run uses `ticket_action_log` with `id`, `action_type: "plugin:my-plugin"`, `status` (`triggered`, `skipped`, or `failed`), optional `url`, and `description`, including failures so the caller can fall back.

### Workflow (when needed)

When the skill is governed by a workspace workflow, create or select it on the Workflows page and add its name to the skill frontmatter:

```yaml
workflow: my-plugin-flow
```

The provider workflow handles connector-specific readiness and operations. Return evidence and outcomes to the calling stage. Follow the core workflow's approval, task creation, and delivery rules.

## How to Verify

Describe the observable checks and evidence that confirm the skill's outcome. For an integration, confirm the selected system responds, verify the result on the intended SDD Space ticket, and check the action log status and URL when available. Report failed readiness checks to the caller.

## Do and Don’t

Describe the skill-specific requirements and actions to avoid. For integrations, store ticket results in SDD Space, confirm with the user before posting to a human channel, and keep credentials and private tokens out of ticket fields.
