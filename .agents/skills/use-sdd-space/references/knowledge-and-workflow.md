# Knowledge and workflow tools

## Connect the project MCP

A project MCP session can operate before any run exists. Start the local SDD Space server for the chosen workspace, and have a project administrator issue a dedicated developer session file:

```sh
pnpm sdd member-session --root /path/to/project --member coding-agent --role developer --output /private/path/agent.json
```

The administrator uses their existing credential for provisioning. The agent host launches the server using the private developer credential file. For example, configure this stdio MCP server in the coding agent's MCP configuration (use absolute paths):

```json
{
  "mcpServers": {
    "sdd-project": {
      "command": "node",
      "args": [
        "/path/to/agent-workspace/sdd-space/sdd/mcp.mjs",
        "--credential-file",
        "/private/path/agent.json",
        "--server",
        "http://127.0.0.1:8765"
      ]
    }
  }
}
```

The packaged executable is `sdd-mcp --credential-file /private/path/agent.json`. The bound credential is read by the host process and every tool request uses the authenticated project API. Keep the credential file private. A viewer session can only read. Human approval tools and policy/identity administration are excluded from this MCP catalog.

The run-scoped MCP remains a separate mode with `--db`, `--project`, `--run`, and optional `--lease`, using the existing machine token in `SDD_MCP_TOKEN`. A runner host supplies these values for a specific checkpoint. This mode exposes the permitted knowledge tools and `workflow_submit` when the current lease permits it.

### Agent command equivalents

| CLI operation                          | Project MCP tool                                 |
| -------------------------------------- | ------------------------------------------------ |
| status, diagnostics                    | project_status, project_diagnostics              |
| source-import, source-inspect, changes | source_import, source_inspect, source_changes    |
| search, retrieve, traverse             | space_entities, space_search, space_neighbors    |
| lookup                                 | space_get                                        |
| propose claim / link (inferred only)   | space_propose_claim, space_propose_link          |
| work-item, draft, run                  | work_item_create, proposal_stage, workflow_start |
| status --run, context, review          | workflow_status, space_brief, workflow_review    |
| replay-context                         | context_replay                                   |
| notifications, ack-notification        | workflow_notifications, notification_acknowledge |
| cancel                                 | workflow_cancel                                  |

Use MCP list-tools and the actual tool input schemas. Source text is passed directly to source_import; the tool does not read arbitrary paths. Pass run IDs and exact revision references where requested. If a result exceeds the MCP response limit, narrow or paginate reads. For mutations, inspect the current state before retrying.

## Access the correct project

From the source workspace run `pnpm sdd <command>`. The packaged CLI exposes the same `sdd` commands. Use `--root DIR` on project commands when working from a different repository. Set `SDD_WORKSPACE` and `SDD_DB` consistently for an external workspace. Online commands accept `--server URL` and `--credential-file FILE`. Use an existing authorized project session. If it is missing, inspect the setup state and obtain the appropriate session through the project owner.

```sh
pnpm sdd --help
pnpm sdd validate-config --root /path/to/project --json
pnpm sdd status --root /path/to/project --json
pnpm sdd api-schema
```

The API schema describes the exact input and response structures. Prefer JSON files for structured input rather than guessing fields. In a source checkout, `sdd-space/docs/implementation-guide.md` has detailed setup, verification, security and migration instructions.

## Retrieve and maintain knowledge

- `source-import --input FILE` imports source material with a stable key and provenance. Reuse the key to refresh a source. The source JSON accepts `key`, `title`, `text`; alternatively pass `--source-file FILE` with metadata excluding text. Use `source-inspect --input FILE` to inspect the returned snapshot reference.
- `search --query TEXT` searches visible entity names. Use `retrieve --input FILE` for ranked retrieval and `traverse --input FILE` for typed relationship traversal with explicit graph bounds. Use `api-schema` to build the actual payloads. Retain references including ID, revision and content hash.
- `changes --filter reviewable`, `review-change --change ID --input FILE`, `notifications` expose source changes and work requiring review.
- `confirm-claim --input FILE` and `confirm-decision-link --input FILE` are authorized human confirmation operations. Agents use `space_propose_claim` and `space_propose_link` on `sdd-project` MCP to propose **inferred** assertions grounded in verified visible provenance (and optional verified `ticketId`/`commitHash`), which deduplicate idempotently and wait for human review in SDD Review before becoming `confirmed`.
- External source integrations use the project's configured `requirement-source` provider under its read scope.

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
