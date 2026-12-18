---
name: clarification
description: Turn a blocking uncertainty into questions written for the people who can answer them, record them on the ticket, and deliver them through a channel the developer confirms.
default: false
start: reason
---

# Clarification

> Start at `reason` and follow each stage's `next`. A branch chooses the next stage from its conditions; `end` finishes the task.

Run this workflow whenever another workflow hits a decision it cannot make alone: competing intents, unclear scope or acceptance, a UX or data-contract choice, an integration or permission unknown, or an operational blocker. The caller hands over the ticket id and the situation, and does not code, create tickets, or change plans while the question is open.

The ticket-writing stages apply once the caller has an SDD work ticket. For intake that has no work ticket yet, use Analyze Evidence and the question-writing reference to ask in the current conversation, then return the answer to the caller for its later specification.

Holds for every stage:

- Ask only what you cannot find out yourself. One decision per question, each ending with `?`, with concise answer choices when they are known.
- Write every question in the language of the audience who must answer it. A `requirement` or `design` question carries no code evidence; a `technical` question carries the evidence that makes it answerable; an `operations` question names systems and owners but never secret values.
- The `questions` command enforces those rules. When it rejects text, fix the wording rather than changing the category to get it through.
- Never send anything to a human channel without the developer's confirmation in the current chat, and never post technical questions to a product audience.
- The ticket stays on `hold` until answers arrive. Never invent an answer to unblock yourself.

## Reason before asking

> key: `reason` · gate: `none` · next: `answerable` · skills: `analyze-evidence`

Use [Analyze Evidence](../skills/analyze-evidence/SKILL.md) to compare the current request, ticket tree, approved specification, source snapshots, and applicable project rules. Check code, tests, designs, and prior notes where they bear on the decision. Work through Who, What, When, Where, Why, and How to identify claims that agree, gaps, and apparent mismatches. Check scope, revision, and authority before treating a mismatch as a conflict.

For each unresolved decision that affects the current work, prepare these four items before drafting a question:

- **Decision**: what exactly must be decided, in one sentence.
- **Why it blocks**: which step cannot proceed, and what would be wrong if you guessed.
- **Options**: the realistic answers you can see and what each implies, with a recommendation if the evidence supports one.
- **Owner**: who can actually answer, which picks the category.

Do not ask what you can find out yourself, do not bundle unrelated decisions, and do not ask the user to choose between options you have not described.

## Can you answer it yourself?

> key: `answerable` · type: `branch`
>
>
> - **Yes: evidence settles it, or the caller can proceed with a local, reversible assumption** → `end`
> - **No: a material mismatch or gap still needs a human decision** → `classify`

Evaluate each decision independently. Choose `end` when all decisions are settled or safe to revisit, and return the conclusions, evidence, and assumptions. Otherwise continue to `classify` with only the material unresolved questions. The answer must change the intended scope, behavior, acceptance, contract, or operational risk.

## Classify and write for that audience

> key: `classify` · gate: `none` · next: `record`

One situation often produces two questions for two audiences; never send the technical one to the BA.

| Category      | Audience               | Writing rule                                                                                                                                                                                  |
| ------------- | ---------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `requirement` | BA / Product Owner     | Product language only. Describe the observable situation and the outcomes to choose between. No file paths, identifiers, method calls, stack traces, SQL, endpoints, or implementation terms. |
| `design`      | Designer / UX          | Same rule; name screens and states, never components or props.                                                                                                                                |
| `technical`   | Tech Lead / Developers | Cite the evidence: path, symbol, log line, endpoint, data shape, and the options with their cost.                                                                                             |
| `operations`  | DevOps / Admin / PM    | Name systems and owners; never paste secret values.                                                                                                                                           |

Read [Question writing](../skills/clarify-decisions/references/question-writing.md). Build each question from the relevant context, cited evidence and uncertainty, impact, and one decision for the recipient. Use exact short quotations when wording matters, neutral wording, and realistic alternatives. Cite product or design sources for product-facing questions and revision-specific code or reproducible observations for technical questions. Mention the intended owner or audience in the delivery message.

Write each question as one top-level list item on one line ending with `?`. Keep evidence references in that line. Use indented bullets only for short answer choices when appropriate, and leave room for the recipient to provide their own answer.

## Record on the ticket

> key: `record` · gate: `none` · next: `channel`

One file per category, validated before writing:

```bash
pnpm sdd ticket questions <ticket-id> --category requirement --questions @requirement.md --dry-run --json
pnpm sdd ticket questions <ticket-id> --category requirement --questions @requirement.md --description "Blocked pending BA decision on <topic>" --quiet
```

The command rejects code evidence in `requirement` and `design`, rejects secrets anywhere, and warns when a `technical` question cites nothing. Fix the wording and review warnings before recording. The command replaces the category text, so preserve existing questions and attributed answers when updating it. Read the ticket back to verify the questions are present in the correct category. The ticket moves to `hold`.

## Find a channel and ask the developer

> key: `channel` · gate: `ask_user` · next: `sent` · capabilities: `clarification-channel`
> Gate: stop and ask the user before continuing past this stage.

Resolve `clarification-channel` using [Context capabilities](../skills/use-sdd-space/references/context-capabilities.md) for the project and channel type, and verify that the selected skill reaches the intended audience. Check `PROJECTS.md` for channel rules. Map each question category to where its audience reads, and send separate messages so each audience sees only its own questions. If no registered provider fits, offer an explicitly supplied channel tool or answers in the current conversation.

Ask the developer in the current chat, one question per category, before sending anything: name the skill, the channel, and the audience, and offer the alternatives (send through that skill, answer here now, or hold without sending). Include the ticket context and the audience-specific questions in the message for review. Use verified channel mentions only when the developer confirms sending, and include sources accessible to that audience.

## Was it delivered?

> key: `sent` · type: `branch`
>
> - **Sent through a channel skill** → `await`
> - **Answered in chat, or no channel fits** → `store`

Record the outcome either way so the ticket shows where the question went:

```bash
pnpm sdd ticket action-log <ticket-id> --action-type plugin:<skill-name> --status <triggered|skipped|failed> --url <message-or-thread-url> --description "<what happened>" --quiet
```

## Wait for the answer

> key: `await` · gate: `ask_user` · next: `store`
> Gate: stop and ask the user before continuing past this stage.

Keep the ticket on `hold`. Read replies back through the channel skill when it supports that; otherwise ask the developer to forward them. Never invent an answer to unblock yourself.

## Store the answers and hand back

> key: `store` · gate: `none` · next: `end`

Store each answer directly below the matching question. Select it by its 1-based position within the category or by its exact text:

```bash
pnpm sdd ticket questions <ticket-id> --category <category> --question <number> --answer "<answer>" --actor "<who>" --description "Answered by <who>" --quiet
```

The command keeps the question and inserts the attributed answer inline so the decision remains readable in context. Use `--clear --category <category>` only when the whole question-and-answer section should be removed from the ticket.

Hand control back to the caller with the decisions summarized. The caller moves the ticket out of `hold` and updates the specification or plan; a changed plan invalidates approval and must be reviewed again.
