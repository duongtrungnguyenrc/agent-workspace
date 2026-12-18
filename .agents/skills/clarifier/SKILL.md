---
name: clarifier
description: Turn a blocking uncertainty into well-formed questions, classify each by who must answer it (BA, designer, tech lead, ops), record them on the SDD Space ticket, then find channel skills (Teams, Slack, Jira, GitHub) and ask the developer before sending.
workflow: clarification
---

# Clarifier

## Overview

Record and route blocking questions on an SDD Space ticket.

## When to Use

Use this whenever another flow hits a decision it cannot make alone: competing intents, unclear scope or acceptance, a UX or data-contract choice, an integration or permission unknown, or an operational blocker. The caller hands over the ticket id and the situation, and does not code or change plans while the question is open.

## How to Use

```bash
pnpm sdd workflow clarification
```

Read the workflow maintained by the team on the SDD Space Workflows page and follow it stage by stage.

## How to Verify

Confirm the questions are recorded in the right category and the ticket stays on hold while awaiting answers. When an answer arrives, check its wording and attribution under the matching question.

## Do and Don’t

Investigate before asking. Confirm the audience and channel with the developer before sending, and keep blocked work paused while the question is open.
