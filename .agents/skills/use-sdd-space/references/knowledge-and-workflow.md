# Knowledge and workflow CLI

## Access the correct project

From the source workspace run `pnpm sdd <command>`. The packaged CLI exposes the same `sdd` commands. Use `--root DIR` on project commands when working from a different repository. Set `SDD_WORKSPACE` and `SDD_DB` consistently for an external workspace. Online commands accept `--server URL` and `--credential-file FILE`. Use an existing authorized project session. If it is missing, inspect the setup state and obtain the appropriate session through the project owner.

```sh
pnpm sdd --help
pnpm sdd validate-config --root /path/to/project --json
pnpm sdd status --root /path/to/project --json
pnpm sdd api-schema
```

The API schema describes the exact input and response structures. Prefer JSON files for structured input rather than guessing fields. In a source checkout, `sdd-space/docs/sdd-baseline.md` has detailed setup, verification, security and migration instructions.

## Retrieve and maintain knowledge

- `source-import --input FILE` imports source material with a stable key and provenance. Reuse the key to refresh a source. The source JSON accepts `key`, `title`, `text`; alternatively pass `--source-file FILE` with metadata excluding text. Use `source-inspect --input FILE` to inspect the returned snapshot reference.
- `search --query TEXT` searches visible entity names. Use `retrieve --input FILE` for ranked retrieval and `traverse --input FILE` for typed relationship traversal with explicit graph bounds. Use `api-schema` to build the actual payloads. Retain references including ID, revision and content hash.
- `changes --filter reviewable`, `review-change --change ID --input FILE`, `notifications` expose source changes and work requiring review.
- `confirm-claim --input FILE` and `confirm-decision-link --input FILE` are authorized human confirmation operations. Prepare evidence for the reviewer when acting as an agent.
- Jira source integration uses `jira-sync --input CONNECTION.json --issue KEY` under the configured read scope.

An Entity identifies a knowledge object across revisions. A Claim states something about it. Relationships connect exact revisions, and Evidence supports or refutes claims with provenance. Use current valid references for decisions and historical references for replay. Prefer explicit confirmation for mandatory rules and decisions; inferred relationships may guide exploration.

## Run the specification workflow

Create or reuse a Work Item. Use its returned `ref` to start the configured workflow:

```json
{
  "workflowId": "ticket-to-delivery",
  "workItem": { "id": "work-id", "revision": 1, "contentHash": "REPLACE_WITH_RETURNED_HASH" },
  "requestId": "stable-request-id"
}
```

Replace the entire `workItem` object with the actual returned reference before execution. Reuse a request ID for a retry of the same request.

```sh
pnpm sdd work-item --input work-item.json --json
pnpm sdd run --input run.json --json
pnpm sdd status --run RUN_ID --json
pnpm sdd context --run RUN_ID --json
pnpm sdd review --run RUN_ID --json
```

Context and review data become available as the workflow progresses. A waiting checkpoint or absent bundle calls for inspecting status and diagnostics. The default workflow includes intent parsing, discovery, clarification when needed, proposal, review, approved execution, verification, delivery review and delivery.

Use `draft --input FILE` and `approve --input FILE` for SDD proposal staging/review. `answer --run RUN_ID --input FILE` responds to a pending workflow checkpoint. These are distinct from `sdd ticket approve` and the ticket-service review controls. The UI provides SDD Review and Knowledge views for the same project.

## Verification and delivery

Use `policy --run RUN_ID` and `policy-audit --run RUN_ID` when available to inspect managed capabilities and evidence of decisions. The CLI exposes `git-observe`, `git-prepare`, `git-commit-prepare`, `git-commit`, `verify`, and `git-deliver`. Check the current schema, approval, repository, candidate commit/diff and evidence before using the corresponding command. Use invariant-waiver operations only when an authorized reviewer has made that decision.

The managed SDD workflow requires a registered executor and its current lease for automatic effects. If no executor is available, retain the run state and report the actual missing capability. Live sandbox enforcement depends on the configured runtime and OS.
