---
name: task-understanding
description: Reconcile incomplete or conflicting evidence and compare material options using 5W1H.
metadata:
  capabilities: decision-analysis
---

# Task Understanding

## Overview

Use 5W1H to reconcile inputs, compare plausible options, and identify decisions that need clarification. Return a concise assessment with evidence, assumptions, and open decisions.

## When to Use

Use before committing to a specification, plan, or design when inputs are incomplete, appear inconsistent, or support materially different approaches. In the clarification workflow, use it at `reason` before drafting questions.

## How to Use

1. State the decision and collect the relevant inputs. For a workflow run, compare the original request with the saved intake references, current graph, exact revisions and tracked source. For SDD Space, start with the current request, approved ticket or specification, source snapshots, and applicable project rules. Use repository code, tests, designs, and prior notes when they bear on the decision. Cite the source and applicable revision, date, or environment where it matters.
2. Compare what each source says using 5W1H. Focus on the dimensions that affect the decision.

   | Dimension | What to check                                                              |
   | --------- | -------------------------------------------------------------------------- |
   | Who       | Affected actors, owners, and who can decide.                               |
   | What      | Requested behavior, scope, deliverables, and acceptance criteria.          |
   | When      | Triggers, sequence, deadlines, and which revision applies.                 |
   | Where     | Products, screens, repositories, environments, and scope boundaries.       |
   | Why       | User goal, rationale, constraints, and the consequences of a wrong choice. |
   | How       | Success, alternatives, exceptions, affected contracts, dependencies, and trade-offs.   |

3. Check whether differences disappear once the actor, scope, environment, or revision is aligned. Weigh sources by their authority for the claim and their applicability. For example, an approved specification establishes intended behavior, while current code and tests show how the current revision behaves. If they disagree, identify whether the difference is an expected change or an unresolved decision.
4. Return the supported conclusion with its evidence, a stated assumption for a local reversible choice, or an open decision. For an open decision, include the relevant conflicting or missing inputs, its impact, the realistic options and trade-offs, a recommendation if supported, and the owner who can decide. Pass material unresolved decisions on SDD Space tickets to [Clarify Decisions](../clarify-decisions/SKILL.md). If you are already in its `reason` stage, continue to `answerable` with those findings. In standalone use, ask the focused question in the current conversation.

For example, an approved requirement to let managers export reports may differ from code that currently allows only admins. That is consistent with an intended change if the approval covers managers. If one applicable product requirement says managers may export all reports and another limits them to their own team, ask the product owner which scope applies, since that choice changes access and acceptance criteria.

## How to Verify

Check that the conclusion follows from sources that apply to the same decision, or that the remaining uncertainty names an observable consequence. Confirm each proposed question asks for a decision that the available evidence could not settle.

## Do and Don’t

- Retain evidence that supports and challenges the conclusion. Mark inferred claims and assumptions explicitly.
- Resolve differences in terminology, scope, or revision through evidence when possible. Avoid turning each 5W1H dimension into a separate question or choosing a source solely because it is newer.
- Keep this assessment read-only. Use the calling workflow for ticket updates, approval, and question delivery.
