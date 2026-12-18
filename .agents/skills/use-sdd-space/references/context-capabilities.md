# Resolve context capabilities

Workflow stages declare capabilities in `capabilities:` and fixed workflow skills in `skills:`. Skills advertise capabilities through comma-separated `metadata.capabilities`, and source providers declare `metadata.source-types`. `pnpm sdd skills --json` and `GET /api/skills` expose these declarations alongside the existing skill roles.

## Project bindings

Put at most one fenced YAML block with `capability-bindings` in the workspace `PROJECTS.md` or an applicable project `PROJECTS.md`. Use YAML scalar names for single providers and a source-type map for requirement providers. Closer bindings override inherited values, with source-type maps merged by source type.

```yaml
capability-bindings:
  requirement-source:
    <source-class>: <source-provider-skill>
  project-knowledge: <knowledge-provider-skill>
  project-memory: <memory-provider-skill>
  code-exploration: <exploration-provider-skill>
```

Run selection before reading the provider skill, from the workspace or with `--project` set to the applicable project directory inside it:

```bash
pnpm sdd skills --capability requirement-source --source-type <source-class> --project <project-path> --json
pnpm sdd skills --capability project-knowledge --project <project-path> --json
```

Replace the placeholders with installed skill names and the source classes those skills declare. The matching API accepts `capability`, `source_type`, `project`, and `provider` query parameters. Pass `--provider <skill>` when the user specifies that provider. Resolve the source type from a recognizable reference or its project context; a short ID shared by several systems needs clarification. The resolver uses the explicit provider, then the project binding, then a sole compatible installed candidate. `ambiguous` and `unavailable` include the candidates for diagnosis. A selected skill reports `readiness: unchecked`. Read it and verify access using the actual connected tools. When the selected provider is unavailable, follow the stage's fallback rules and record the reason. An explicit but incompatible or missing provider is a selection error to resolve with the caller.

## Workflow authority and applicability

Capabilities describe the services a stage may need. The stage's instructions determine when they apply. A request supplied directly in the conversation or an existing SDD ticket can proceed using that material without an external fetch. Read all relevant external sources when several are supplied and retain their separate identities and citations. Preserve multiple references in the snapshot and specification when the workspace ticket has one primary source slot.

Providers return evidence and outcomes to the calling stage. They follow its scope, approval state, and persistence contract. A provider-specific workflow handles connector details only after that provider is selected. Core planning controls task creation and approval. Core clarification controls question categories and delivery confirmation. Core implementation controls execution and local review. Direct user approval and the current assigned workflow remain authoritative.

The workspace supplies capability contracts and SDD methodology. Projects install or author provider adapters and bind them explicitly. A missing integration returns `unavailable` and the caller follows its input or tool fallback. Connector-specific workflows belong with the corresponding project integration. The workspace does not ship a default repository explorer or project-knowledge adapter because those depend on the project's tools, data scope, and authorization.

Use the active execution surface's records. A workspace ticket uses `source_*` and ticket approval, while an Engine run uses its source revisions, Context Bundle, and checkpoint policy. In a ticket-only project, read available ticket specifications and project rules and record an unavailable knowledge connector as a limitation. Required Engine context or required project inputs still block the affected work when missing.

## Requirement source

A source provider returns the external system, stable item ID, canonical URL, title, applicable requirement text, and cited evidence. Include source revision or last-edited time when available, plus any limitations. Label content that came from comments, child pages, or design links. Distinguish a complete snapshot from a summary or partially available result.

The workspace task workflow uses the existing [source fields](tickets.md#source-tickets). Keep the source system and ID stable across refreshes. Attach the captured revision and source limitations to the snapshot or planning evidence. An Engine workflow uses the existing `source_import` and revisioned Context Bundle when authorized. Never replace recorded scope silently after approval. If the source refresh changes scope or acceptance, revise the specification and plan through the existing review flow.

For workspace tickets, record the selected skill and fetch outcome using `pnpm sdd ticket action-log <id> --action-type plugin:<provider> --status <triggered|failed|skipped> --description <outcome> --quiet` once the work ticket exists. Record the other context providers and their evidence or limitations in the specification. Project instructions and connector credentials control which data may be accessed.

## Combine context

- Treat a sourced requirement as input to the specification and keep its original authority and revision visible.
- Use project knowledge for confirmed project rules and decisions, including mandatory invariants under the current policy.
- Use project memory as historical context and verify any claims that affect the plan.
- Use code exploration for current behavior, dependencies, and tests. Record a permitted targeted-read fallback and its limitations.
- Use [Analyze Evidence](../../analyze-evidence/SKILL.md) to compare claims with their citations. Continue with supported conclusions and local assumptions. Use [Clarify Decisions](../../clarify-decisions/SKILL.md) for decisions that remain open and materially affect scope, behavior, acceptance, or risk.

## Clarification channel

When a project sends questions outside SDD Space, a `clarification-channel` skill identifies its supported channel types in `metadata.source-types`. It describes how to verify the recipient and channel and return the message URL or delivery status. Select it through the same capability resolver, and follow the clarification workflow's developer confirmation before sending. If no provider is available, the developer may select an authorized tool or respond in the current conversation.

## Delivery

A `delivery` provider describes the project's repository host, authentication checks, branch publication, and review-request operation. Return the resulting review URL, identifier, and state for the core workflow to record. If no provider is registered, use an authorized project-supplied tool if available. Otherwise report the missing capability with the branch and commit needed to resume. Local review and completion gates remain with the implementation workflow.
