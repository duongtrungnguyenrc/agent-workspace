# Writing questions that support decisions

Use this reference at the clarification workflow's `classify` stage. The input is the unresolved decision from Task Understanding, including the relevant evidence, impact, options, and decision owner.

## Frame the question

Give the recipient enough information to answer without repeating the agent's investigation. Use the following sequence in a concise, self-contained question:

1. **Context** — identify the ticket or feature, affected actor, situation, and trigger. Select only the relevant dimensions of 5W1H.
2. **Evidence and uncertainty** — state what the applicable sources actually say and what is missing or inconsistent. Cite each material claim near its source. Quote a short exact passage when wording matters; label a paraphrase or inference as such.
3. **Impact** — explain the observable behavior, data, acceptance criteria, or operational decision that depends on the answer.
4. **Question** — ask the owner to make one specific decision. Use an open question when the answer space is unknown, or present the realistic alternatives when those are established. A recommendation is optional and needs a reason tied to the evidence.

Phrase the question neutrally and give choices comparable detail. Include an alternative only when it represents a feasible decision. Allow the recipient to supply another answer, especially when the available options may be incomplete. Separate decisions that can be answered independently. When later questions depend on an earlier answer, ask the prerequisite first and revisit the dependent ones after the answer.

## Cite the context

| Source                           | Reference to include                                                                                                                             |
| -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| SDD Space or external ticket     | Displayed ticket ID, title or section, and source URL or revision when available.                                                                |
| Requirement or decision document | Document title, exact section or decision ID, applicable revision or date, and accessible link.                                                  |
| Design                           | Screen or flow, frame or state, design version, and approved Figma or design link when available.                                                |
| Code and tests                   | Repository, file and line or symbol, commit or working-tree context. Use a verified immutable revision link to cite committed source code.       |
| Logs or reproduction             | Environment, relevant timestamp or run ID, sanitized observation, and reproducible steps where needed.                                           |
| Conversation                     | Speaker, date and message or thread reference when available. Attribute a statement accurately without assuming the speaker approved a decision. |

Check references against the material actually read. For a conflict, identify both applicable positions. For a gap, name the scope searched and the decision still missing. If the relevant source is unavailable, state that limitation and ask for the material or decision needed. Preserve the distinction between the current implementation, an approved requirement, and a proposal. Use sources accessible to the recipient and keep private links and secrets out of shared channels.

## Write for the decision owner

- **Requirement (BA / Product Owner).** Describe the business scenario and effect on users. Cite ticket requirements, product documents, and decision records. Translate technical findings into observed behavior and keep paths, symbols, logs, and API terminology in the technical record.
- **Design (Designer / UX).** Name the screen, actor, interaction, state, and design reference. Cite frame or state names and versions. Ask which experience should be delivered in product language.
- **Technical (Tech Lead / Developers).** Specify the affected contract or component and relevant revision. Cite code, API contracts, tests, and sanitized observations. Provide just enough reproduction detail to make the decision answerable.
- **Operations (DevOps / Admin / PM).** Identify the environment, service, relevant time, and affected action. Cite the run, policy, release, or incident record and ask the responsible owner for the operational decision.

Mention the intended audience or known decision owner in the delivery message. Use an actual channel mention only if the identity and channel are confirmed and the developer authorizes sending. Keep questions understandable if forwarded or read outside the original conversation.

## Use the SDD Space question format

The ticket command and UI match answers by category and 1-based question position. Write one top-level Markdown bullet per question, on one line, ending with `?`. Keep the context, citation, and impact in that line so the question card displays them. Plain-text source IDs, section names, and verified URLs remain readable in the question card. Use nested bullets only for choices, as the UI interprets them as answer buttons. Use two to six concise choices (up to 80 characters each) when appropriate. The answer field also accepts free text.

Each example below is illustrative; the ticket IDs, source names and code locations represent hypothetical input. Replace them with verified references for the real task.

### Requirement

```markdown
- In SDD-42, Report export, the Scope section says "all reports", while the Access rules section limits managers to their team. This determines which records managers can export. Which report scope should managers have?
  - Reports from their own team
  - Reports from all teams
```

### Design

```markdown
- In SDD-57, Report search, the Reports v3 design frame "Empty results" shows a blank table, while the No-results flow specifies a message and reset action. This affects how users recover when no reports match. Which empty-results experience should we use?
  - Display a blank table
  - Display a message with a reset action
```

### Technical

```markdown
- For SDD-61, Import retry, the Integration contract, Retry section, requires duplicate protection, but `src/import/retry.ts:84` creates a record on each retry and `src/import/retry.test.ts:29` covers only success. This can duplicate a record after a timeout. Which key should identify a repeated import request?
  - Client-provided request identifier
  - Existing external record identifier
```

### Operations

```markdown
- For SDD-72, Report release, the staging release checklist, Access review section, requires an approved export account, but the release notes do not identify its owner. Deployment cannot complete the access review until ownership is confirmed. Who is responsible for approving that staging account?
```

Before recording, read the question as the recipient and check that the source, observable discrepancy, consequence, and decision make sense without the rest of the conversation. Dry-run each category and resolve relevant warnings. Read back the ticket after writing to ensure questions and options are intact. The `questions` command replaces the category's existing text, so preserve existing questions and attributed answers when updating a category. When sending through a channel skill, carry the same evidence and question text, using audience-appropriate sources and verified mentions.

## Basis for the guidance

- [Pew Research Center, Writing Survey Questions](https://www.pewresearch.org/writing-survey-questions/) — adapt its principles of clear, specific, neutral wording, single-concept questions, and reasonable response choices to stakeholder decisions.
- [GitHub Docs, Getting permanent links to files](https://docs.github.com/en/repositories/working-with-files/using-files/getting-permanent-links-to-files) — cite a specific revision and line range so technical evidence remains reproducible.
