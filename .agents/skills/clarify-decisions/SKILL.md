---
name: clarify-decisions
description: Investigate blocking uncertainty with 5W1H, classify unresolved decisions by audience (BA, designer, tech lead, ops), record questions on the SDD Space ticket, and confirm the delivery channel with the developer before sending.
workflow: clarification
metadata:
  capabilities: decision-clarification
---

# Clarify Decisions

## Overview

Compare conflicting or incomplete inputs with 5W1H, then record and route questions that need a human decision on an SDD Space ticket.

## When to Use

Use this whenever another flow hits a decision it cannot make alone: competing intents, unclear scope or acceptance, a UX or data-contract choice, an integration or permission unknown, or an operational blocker. The caller hands over the ticket id and the situation, and does not code or change plans while the question is open.

Before a work ticket exists, use the same question-writing method in the current conversation and return the decision to intake. Record it on the work ticket when the calling workflow creates that ticket. For a suitable group, ask whether to link it or create a separate group. Use the [scope confirmation procedure](../use-sdd-space/references/tickets.md#intake) for the local decision.

## How to Use

Use the current `clarification` stage. Call `workspace_workflow_get` with `name: "clarification"` if guidance is missing or stale.

Read the workflow maintained by the team on the SDD Space Workflows page and follow it stage by stage. At `reason`, use [Task Understanding](../task-understanding/SKILL.md) to compare the relevant inputs and identify any unresolved decision. At `answerable`, return the evidence to the caller when it settles the issue.

At `classify`, read [Question writing](references/question-writing.md) for the question structure, source citations, audience-specific wording, mentions, and ticket format. Include the relevant context, evidence and uncertainty, impact, and the decision needed. Cite actual sources and present plausible choices where available. Use one self-contained question per decision.

## How to Verify

Check that each question addresses an unresolved decision, identifies the relevant sources, and states what the answer changes. Read each question from the recipient's perspective, validate the category with `--dry-run --json`, and check the recorded questions and choices. Confirm the ticket stays on hold while awaiting answers. When an answer arrives, check its wording and attribution under the matching question.

## Do and Don’t

Use 5W1H to investigate before asking. Skip questions the evidence resolves and leave local, reversible assumptions to the caller. Confirm the audience and channel with the developer before sending, and keep blocked work paused while the question is open.
