# Local SDD Engine baseline

The [Phase 0 E0.3 ticket](https://app.notion.com/p/8f45abba56b38231b1d7018c09784a58) adopts the existing workspace at commit `64e01b04297d02d0c52e542ed16b06b95f48c64d`. Both workspace packages are private and the reviewed checkout has no top-level license notice. Use `pnpm-workspace.yaml`, the package manifests, and `pnpm-lock.yaml` to trace direct and transitive dependencies. Distribution rights and dependency license review remain open.

The [delivery rebaseline](sdd-rebaseline.md) maps Phase 0–2 tickets to this inventory and records the draft estimates and critical path for owner review.

| Existing component                                                   | Approach | SDD scope                                                                                                                    |
| -------------------------------------------------------------------- | -------- | ---------------------------------------------------------------------------------------------------------------------------- |
| Root pnpm workspace, `sdd-space/cli/sdd.mjs`, `sdd-space/ui`   | Reuse    | Local CLI and Kanban entry points                                                                                            |
| `sdd-space/cli/domain.mjs`                                         | Refactor | Separate domain rules, application services, and SQLite migrations behind repository interfaces                              |
| `sdd-space/server/api.ts`, `sdd-space/server/http.ts`            | Reuse    | Keep the Express adapter over local application services                                                                     |
| `sdd-space/server/gateway/dispatch` and `gateway/persistence`      | Refactor | Reuse dispatch context assembly and durable run records where compatible with Context Bundles and Context Sessions           |
| `sdd-space/server/gateway/runtimes`, `sdd-space/server/security` | Reuse    | Local runtime adapters and credential handling                                                                               |
| `.agents/workflows` and `.agents/skills`                             | Reuse    | Preserve current ticket workflows while adding versioned SDD workflow definitions                                            |
| Knowledge core                                                       | Build    | Entity, Claim, Relationship, and Evidence contracts with claim-level provenance, immutable revisions, and freshness metadata |
| Source adapters and context compiler                                 | Build    | Source ticket snapshots, graph lookup, compiled Context Bundles, and execution-scoped Context Sessions                       |

## Workspace feature boundaries

[E1.0](https://app.notion.com/p/4315abba56b381ecbc44cd1057a3e58b) separates ticket and workspace behavior from transport. The CLI dispatcher and Express compose the same ticket service and workspace operations through `cli/domain.mjs`.

| Responsibility                  | Current owner                                                                                                                                        | Verification                                                                                                           |
| ------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| Database startup and migrations | `sdd/persistence/workspace-database.ts` opens SQLite and applies workspace and SDD migrations in one transaction.                                    | Database baseline tests exercise backup, restore, migration and rollback.                                              |
| Ticket operations               | `tickets/application/ticket-service.mjs` coordinates lifecycle, approval, questions, search and progress using ticket rules and persistence modules. | CLI approval tests exercise rollback and invalidation. The local smoke test reads the same ticket through CLI and API. |
| Workspace workflows and skills  | `workspace/workflows.mjs` handles workflow files and activation. `workspace/skills.mjs` handles skills and the marketplace.                          | Workflow document and marketplace tests cover parsing, round-trips and installs.                                       |
| SDD Knowledge Core and Context  | `sdd/contracts`, `sdd/application` and `sdd/persistence` own knowledge contracts, context compilation and SQLite storage.                            | Contract and persistence suites exercise revision pins, provenance, graph traversal and context readiness.             |

## Verify and run locally

Use Node 24 and the pnpm version pinned in the root manifest. From the repository root:

```sh
pnpm install --frozen-lockfile
pnpm sdd:check
pnpm --filter sdd-space test:gateway
pnpm sdd:test:contracts
pnpm sdd:test:evaluation
pnpm sdd:build
pnpm sdd:test:local
pnpm sdd:serve
```

The test suite opens loopback ports. Use the URL printed by `sdd:serve` to open Kanban. SQLite initializes on first use. To run against an isolated database, set `SDD_DB` to an absolute path under an existing private directory before invoking the CLI or server.

`GET /api/health` follows the existing API authentication policy and reports whether the server can query the ticket database. The local smoke test creates an isolated SQLite database, starts the server on an ephemeral loopback port, writes a ticket through the CLI, reads it through the API, and checks that the built Kanban shell loads.

A temporary checkout with an empty pnpm store passed frozen installation, type checking, the SDD contract and evaluation suites, the production build, and the local smoke test under Node 24.14.0 and pnpm 11.0.9. The workspace gateway suite passed 261 tests with one skip. GitHub CI and required-check configuration still need repository-side verification.

### Automated acceptance evidence

The SDD baseline workflow runs Gateway regression, SDD contract, offline evaluation, and local smoke as separate jobs. Each test job writes JUnit results associated with the commit and run attempt. The aggregate `verify` check requires static verification and every test job to pass.

| Acceptance area                            | Job                | Fixtures and checks                                                                                                                                                        |
| ------------------------------------------ | ------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Legacy data and SQLite migration           | Gateway            | `database-baseline.test.ts` exercises a synthetic legacy WAL database, interrupted migrations, foreign keys, and approval invalidation.                                    |
| Workspace snapshot and artifact recovery   | Gateway, Contracts | `database-baseline.test.ts` rejects corrupt blobs and cleans up failed restores. `workflow-runs.test.ts` checks restored run state, artifact bytes, and verifier evidence. |
| Exact workflow, approval, and context pins | Contracts          | `workflow-runs.test.ts` exercises review, trusted verification, restart, lease recovery, stale inputs, and repeated approval requests.                                     |
| Connector provenance and access            | Contracts          | `jira-source.test.ts` and `source-imports.test.ts` exercise fake MCP responses, the real vault and SQLite store, and concurrent source refresh.                            |
| Claims, traversal, and conflict detection  | Contracts          | `knowledge-assertions.test.ts` exercises scope, freshness, graph paths, evidence, and confirmed claim comparisons.                                                         |
| Context quality                            | Evaluation         | `retrieval-benchmark.test.ts` and `score.test.ts` replay the synthetic corpus against SQLite and check split isolation and citation scoring.                               |
| CLI, HTTP, and built Kanban                | Local              | `local-smoke.test.mjs` starts the built application against a private temporary SQLite workspace and exercises the authenticated entry points.                             |

Use the commit and run attempt to associate a failure with its exact test report, then reproduce the named suite locally. Track any proposed quarantine of an acceptance-critical test with an owner, expiry, and approved risk decision. Hosted workflow verification, full P0 traceability, and independent real-harness evidence remain open.

The local Windows workflow checks passed for ticket-to-delivery across restart,
lease recovery, pinned workflow definitions, review promotion, source ingest,
verifier evidence after restore, and workspace backup through the CLI. These
checks use temporary synthetic workspaces. A recovery rehearsal against a
copied pre-SDD database remains open.

## Versioned SDD contracts

[E0.5](https://app.notion.com/p/e655abba56b38385bc61810e5091b913) defines the first transport-neutral schemas in [v0.ts](../sdd/contracts/v0.ts). The CLI currently enters through `cli/commands.mjs`, the local HTTP API through `server/api.ts`, and Gateway through its own routers. Existing tickets continue to use the legacy contract at those entry points.

The CLI and the protected local HTTP API share a validator for workflow JSON:

```sh
pnpm sdd sdd-validate-workflow sdd-space/sdd/fixtures/.sdd/ticket-to-delivery.json
pnpm sdd sdd-workflow-schema
```

Send a definition to `POST /api/sdd/v0/workflows/validate` for the same validation over HTTP. On success, both entry points return a revision reference with a SHA-256 of the normalized definition. HTTP validation errors return a correlation ID and, where applicable, a precise field path. The CLI exits with status 2 for invalid definitions.

The schema command emits an OpenAPI 3.1 operation and an MCP tool descriptor derived from the same Zod input. The descriptor is ready for a future MCP server to register. The application validates cross-step references at runtime. Workflow definitions pin both schema version and definition revision. Require an explicit migration for incompatible changes and preserve the historical schema for reading pinned revisions.

The [JSON contract fixture](../sdd/fixtures/.sdd/ticket-to-delivery.json) exercises analysis, review, execution, and verification references. The project configuration compiler also validates YAML workflows, approval paths, and restricted transition conditions. Action registration and durable execution belong to the workflow runtime ticket.

The approval application service accepts an explicit decision for an exact draft revision. It takes an authenticated human principal and resolves approval permission and current policy pins for the draft's project through an authority port. The SQLite store writes the executable ticket and its approval attribution in the same transaction that reads the draft. Retrying an accepted approval returns the stored artifact while the reviewed inputs remain current. Editing a draft creates another revision and preserves the approved artifact for audit.

The SQLite project authority resolves approval membership and current policy pins on the same connection as the approval transaction. Reviewer and administrator permissions are separate and scoped to a project. Local machine credentials are scoped to a project and explicit actions. SQLite stores a token digest, expiry, and revocation state. Agent credentials can prepare proposals, while trusted runner credentials can carry verification authority. The legacy CLI and Kanban approval path now commits the approved plan and its audit event together.

Open decisions include how to obtain a verified reviewer principal in standalone mode and which local HTTP and MCP operations to expose. Provisioning methods are internal to trusted adapters. They have no public endpoint.

## Project configuration and workflow compilation

From the repository root, create and validate a configuration for a target workspace:

```sh
pnpm sdd init --root /path/to/workspace --project my-project
pnpm sdd validate-config --root /path/to/workspace --json
```

The released package also installs an `sdd` executable. Initialization creates `.sdd/project.yaml`, the ticket-to-delivery workflow, and the local SQLite workspace. It refuses to overwrite an existing `.sdd/` directory. Validation discovers the nearest `.sdd/` directory from the working directory, exits 2 on invalid configuration, and emits file and path diagnostics plus line and column for YAML parser errors.

Track project declarations in `.sdd/` and keep runtime state and secrets in local storage. Repository paths are relative. MCP connectors declare an HTTPS or loopback HTTP endpoint, read-only operation, and an optional vault credential reference. The configuration compiler verifies cross-references and checks that every path to an effect goes through the effect's declared approval gate.

The parser uses YAML 1.2 with unique string keys, a 256 KiB per-file limit, bounded nesting, and aliases disabled. The CEL evaluator accepts only declared boolean workflow flags and operators. Its parser limits expression size, AST nodes and depth. Ticket or tool data must be converted to trusted flags by the runtime before evaluation. [YAML parser documentation](https://eemeli.org/yaml/), [CEL library documentation](https://github.com/marcbachmann/cel-js)

Increase the manifest revision when bundle content changes, and increase each changed workflow's own revision. Hashes use normalized parsed content. The SQLite configuration store stages validated revisions, requires project administration permission for activation, and records activation and rollback atomically with the active pointer. Validation and initialization leave the active pointer alone.

## Durable workflow runtime

[E1.5](https://app.notion.com/p/fcf5abba56b3822da59701e1cd721777) adds a SQLite business workflow runtime that pins the Work Item, definition, configuration, and policy when a run starts. Each state change, timeline event, and next-step record commits together. Idempotency keys protect start, approval, and completion. The worker invokes registered executors outside the transaction with a deadline and abort signal.

An expired automatic step can retry within its configured attempt and backoff limits. An interrupted side-effect step is held for review because expiry cannot establish whether its effect completed. The runtime generates and stores the Context Session during discovery. Before granting a sensitive action, it rechecks the current context, the exact ExecutableTicket revision, and the approval that bound them. Changing the Work Item, configuration, or relevant evidence can invalidate that authority.

The fake runner verifies restart, review, execution, verification, and delivery through this interface. Completing verification requires the receipt produced under the current lease. The runtime records the receipt in the timeline and checks the report's hash again before authorizing delivery. The local API exposes start, status, answer, and cancel. The live Gateway executor adapter remains pending.

The local worker adapter checks the Git worktree before invoking a registered delivery action. It resolves the repository path from the pinned project configuration, requires a clean worktree, and compares HEAD and the SHA-256 of the binary base-to-HEAD diff with the verification receipt. A failed check holds the side-effect step. Push and PR execution still require their own approved executor.

### Trusted local verification

The local verification checkpoint runs checks from the pinned technology profile.
The first report format is a JSON object with `passed` and `findings`.
A verifier writes one object to standard output and exits with status 0 for a
pass or 1 for a check failure. Each finding provides a message and can include
a repository-relative path, line, and remediation. Invalid JSON, a conflicting
exit status, an output limit, and a timeout produce inconclusive checks.

For example, add these entries to a profile's `verification` list and activate
the new project revision before starting a run.

```yaml
verification:
  - id: project-tests
    kind: command
    enforcement: block
    program: node
    args: [scripts/verify.mjs]
    cwd: .
    timeoutMs: 30000
  - id: protected-paths
    kind: path
    enforcement: block
    forbiddenPaths: [.sdd]
```

From an administrator session, run `sdd verify --run ID --input FILE` when the
run reaches the verification checkpoint. The local input file supplies
`repository`, the exact `baseCommit` for the proposed change, and a
`programs` object mapping program IDs to absolute operator-approved
executable paths outside the workspace. Arguments and working directories
come from the pinned profile. The runner uses a fixed minimal environment,
rejects symlinked working directories, and bounds combined output to 128 KiB.
It compares the clean Git worktree before and after execution.

Each report pins the verifier, run, step, ExecutableTicket, Context Bundle,
configuration, repository, commit, and diff. Applicable invariants map to checks
by verification method. The report links those methods to exact rule revisions.
Block failures return the starter workflow to discovery. Inconclusive block
checks hold delivery. Warning findings remain visible, and an off check is
skipped. A required invariant still needs an exact passing check.

This adapter currently verifies one configured repository per run. The
operator supplies the base commit and approves the executable mapping.
Commands run with the local service user's OS permissions. Separate process
isolation, network controls, and multi-repository verification remain open.

An invariant can opt into exceptions with `waiverMaxHours` in the project
manifest. A project administrator can approve an exception while the run is
at verification with `sdd waive-invariant --run ID --input FILE`. Supply
`requestId`, the exact `invariant` revision from `sdd context`, the
`repository` and `baseCommit` used for verification, a `rationale`, and an
`expiresAt` timestamp within the configured duration. The CLI records the
current Git implementation, Context Bundle, and approved ExecutableTicket.

The evidence panel labels an exception as waived and shows its approver,
rationale, and expiry. Verification still needs a trusted receipt, and
blocking profile checks still apply. Delivery rechecks the waiver at
authorization time. Use `sdd waiver-history --run ID` to inspect the
append-only decisions after expiry.

## Authenticated local API and CLI

### Local workflow MCP

The released package includes `sdd-mcp`, a stdio server for one workflow run. Launch it with `--db /path/to/workspace.sqlite --project PROJECT --run RUN` and inject `SDD_MCP_TOKEN` from the local credential manager. A project-scoped machine credential with `project.read` enables `workflow_status` and `workflow_current`.

A trusted runner with `workflow.execute` can also pass `--lease LEASE` to delegate `workflow_submit` for the exact automatic checkpoint on that lease. Discovery, verification, and sensitive effects stay with their registered executors. The server checks credentials on each call. Keep the runner credential in the host process and away from the agent prompt.

Pass `--http-port PORT` to opt into Streamable HTTP on `127.0.0.1`. The server prints its `/mcp` URL to stderr. The client sends the same machine credential as a bearer token. The endpoint uses stateless JSON responses, checks Host and Origin, and caps requests at 128 KiB. Bindings to the project, run, and optional lease come from the host's launch arguments. [MCP transport specification](https://modelcontextprotocol.io/specification/2025-11-25/basic/transports)

After initialization, provision a credential on the machine that owns the SQLite workspace:

```sh
pnpm sdd bootstrap --root /path/to/workspace
pnpm sdd login --root /path/to/workspace
pnpm sdd sync --root /path/to/workspace
pnpm sdd activate --root /path/to/workspace
```

`bootstrap` is an offline operation for the OS user who can already write the workspace database. It grants the first project owner the project administrator, developer, and approver roles, then writes a project-scoped bearer credential with a 24-hour expiry under `~/.config/sdd-space/sdd-sessions/`. The private credential file is keyed by the workspace path and kept outside the project checkout. The database stores a digest. `login` checks the credential with the running server, and `logout` revokes it. Supply a new path with `--credential-file` when renewing. Keep credential files outside agent worktrees.

The online commands use the existing server at `http://127.0.0.1:8765` by default. Pass `--server` for a different loopback port. The local API accepts credentials in the Authorization header, checks the socket address and Origin, and validates project permission before each operation. The CLI uses a direct loopback connection. It rejects redirects.

To create a Work Item locally, put its `id`, `title`, and `description` in a JSON file and pass it to `sdd work-item --input FILE`. Use its returned `ref` as the Work Item revision in a `run` request, along with `workflowId` and your `requestId`. Use `sdd status --run ID` to inspect the checkpoint and timeline. Send the exact pending checkpoint to `sdd answer --run ID --input FILE` when review is required. Draft staging and promotion use `sdd draft` and `sdd approve`. Use `sdd search --query TEXT` to search entity names and `sdd traverse --input FILE` to follow relationships from an entity. Run `sdd api-schema` to export the request and response schemas for the local routes.

## Knowledge Core

The SQLite entity repository stores project-scoped identities and immutable, content-addressed revisions. Work Items can be created without an external source. Updating an entity requires its current revision and preserves the previous revision for pinned reads. Application rules validate relationship types, exact endpoint revisions, project scope, confirmation authority, and cycles for dependency, hierarchy, and supersession links. Revision history for one identity stays in the entity revisions table. Supersession links connect distinct knowledge identities.

Knowledge assertions, source snapshot metadata, citations, and supporting or refuting Evidence links now have project-local SQLite records. Each assertion write pins its endpoint and source revisions, records its actor, and appends a revision instead of overwriting history. The machine credential and the human confirmation checks run inside the write transaction.

Current graph reads traverse outgoing links with explicit relation, depth, result count, and scope bounds. Updated entities or source snapshots exclude older pins from current traversal while exact historical revisions remain readable. An inferred link appears only when requested. The authenticated local API exposes entity search and graph traversal. The human session can read unscoped relationships and citations in its own project. Project-scoped retrieval is available through the local API. Selected workflow steps can also enable lease-scoped MCP tools for knowledge and evidence.

## Local member sessions and managed policy

A project administrator can issue a private, 24-hour session for a distinct
local actor with one role, using the administrator's credential file.
The output path must be new. For example:

```sh
pnpm sdd member-session --member reviewer --role approver --output /private/path/reviewer.json
pnpm sdd member-revoke --member reviewer
```

Use the issued file with `--credential-file`, or use its project and token in
the local review page. The generated actor ID, for example
`my-project:member:reviewer`, is the value to use as a workflow assignee.
The revocation command invalidates that member's active project sessions.

For a managed effect, `sdd policy --run ID` previews the pinned capability
decision for project administrators. `sdd policy-audit --run ID` reports
decisions made during queuing, dispatch, delivery-path checks, completion, and
scoped MCP queries. The audit pins the actor, step, policy, configuration,
Work Item, and the Context Bundle and approved ExecutableTicket when available.

A capability can list registered executor `actions`. Delivery capabilities
can also list allowed `repositories` and `deliveryPaths`. Path entries match
a file or directory prefix in the verified commit diff. Managed delivery holds
changes to `.sdd` configuration. Stage and activate configuration through the
project administrator flow. Local operating-system and external harness
enforcement still depend on the deployed boundary.

## Review a workflow in Kanban

Open **SDD Review** from the Kanban navigation and connect with the project ID
and an SDD local token provisioned by `pnpm sdd bootstrap`. The page holds the
token in memory until you disconnect or leave the review page.

The workflow board includes visible Work Items awaiting a run and groups
existing runs by the stage reported by the local API. The board refreshes
while the page is visible, so CLI and worker transitions appear without a
manual reload. Use the page controls to browse older runs. Select a card to
read its details and timeline.

Open **Knowledge** in the same project session to search visible entities,
claims, snapshots, and evidence. Filter by record type or truth domain.
Open an entity's relationships to inspect exact edge revisions and cited
paths. You can include those relationships in the next search to see which
paths contributed to retrieval.

Select a run to inspect its Work Item, Context Bundle, and timeline. Select an
Agent Ticket revision to see its proposal and citations. For a revised ticket,
**Compare previous revision** shows the proposal fields that changed. Open
verification evidence from the timeline to inspect its commit, diff, receipt,
and invariant results.

Approval of an execution checkpoint pins the reviewed Agent Ticket and Context
Bundle, promotes the draft, and advances the run in a single transaction.
Reviewers can request changes or reject and hold the run with a rationale.
Refresh a changed checkpoint before reviewing it again. A workflow can set
`assignee` and `deadlineMs` on its `human_review` control. The deadline starts
when the run reaches that checkpoint, and the assigned actor must still hold
the applicable approval permission.

## Offline context evaluation

The local workflow worker builds a discovery bundle from the project's pinned configuration and current Work Item. It follows typed graph paths, ranks constraints and dependencies first, and retains the citations and exact relationship revisions. Inferred paths appear as suggestions. Missing, restricted, stale, or out-of-budget required context keeps the run from execution. The runtime recompiles these pinned bundles before sensitive effects so a newly applicable constraint can invalidate an earlier approval.

[E0.4](https://app.notion.com/p/4d95abba56b38210b374019c45e22cb7) now covers 20 synthetic scenarios, including indirect invariants, scope conflicts, and stale verification evidence. The scorer evaluates 13 development and 7 holdout cases separately, reports the dataset SHA-256, and accepts explicit predictions so it can run without Jira or an agent.

```sh
pnpm sdd:evaluate development predictions.json
```

Provide a JSON object keyed by scenario ID. Each entry has a `facts` array with `id`, `group`, `source`, `revision`, and `freshness`, plus a `missing` array of gap descriptions. A missing prediction counts as no facts or gaps retrieved. The bundled labels and locators are synthetic. Representative repository and source snapshots, independent labeling, and pilot thresholds are pending.

### Golden dataset labeling and review

For E3.1, export the text for one split with
`pnpm sdd:benchmark-retrieval <development|evaluation> --embedding-input`.
The export contains request and observation text without scoring labels.
After encoding those strings with a local model, pass the vector artifact to
`pnpm sdd:benchmark-retrieval <development|evaluation> embeddings.json`.
The artifact contains `version` (1), `model`, `modelRevision`, `dimensions`,
`split`, and the `datasetHash`, `corpusHash`, and `inputHash` from the text export.
Its `scenarios` object is keyed by scenario ID in the selected split. Each
entry has a `query` vector for the request and an `observations` object keyed
by the observation IDs in `sdd/evaluation/corpus.ts`. Generate vectors from
the request and observation text without supplying gold labels to the model.
Record the model and embedding configuration used for the export.

The comparison reads only the local artifact. It reports candidate retrieval
metrics separately from deterministic mandatory-context resolution, and
ranking latency excludes embedding generation. Run without an artifact to
replay the deterministic baseline alone.

Start with 20–30 representative tickets. Cover multi-hop requirements, revised
decisions, conflicting evidence, restricted sources, and requests with missing
context. For each ticket, capture the minimum approved issue text, repository
excerpts, and graph observations needed to replay it offline. Record the source
owner, approved use, redactions, and revision or hash in the review record.
Use synthetic material when permission to retain a source is unavailable.

| Label      | Evidence required                                                                                                                  |
| ---------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| Mandatory  | An applicable requirement, invariant, or decision supported by a current citation and a permitted graph path from the work item.   |
| Relevant   | Current evidence that helps answer the request and is optional for execution.                                                      |
| Historical | A superseded fact or stale observation with an identifiable prior revision.                                                        |
| Conflict   | Incompatible statements or refuting evidence about the same subject and applicability scope. Cite both sides in the review record. |
| Missing    | A specific fact needed to resolve the request for which the fixture has no sufficient, accessible evidence.                        |

Record whether each observation concerns intent, implementation, or
verification independently of its label. Record confirmed, inferred, and
unknown assertions separately in the review notes. An inference can suggest a
candidate for inspection. Mandatory labels require corroborating evidence.
For each scored fact, record the expected source locator, exact revision,
freshness, and ordered relationship path. Explain exclusions in the review
record, including scope mismatch and restricted evidence.

Two reviewers independently label the same representative sample before
examining benchmark output. Record disagreements by scenario and field,
the supporting citations, and the resolution agreed with the dataset owner.
Keep related tickets and revisions in the same split. Freeze the development
and holdout assignments with the dataset version, label hash, corpus hash,
and runner settings. Tune on the development split. Use the holdout to
verify the frozen configuration against thresholds the owner approved before
tuning. Record privacy and dataset-owner approvals before promoting the
dataset for pilot use.

### Retrieval replay baseline

Run the actual SQLite retrieval service against the synthetic offline corpus:

```sh
pnpm sdd:benchmark-retrieval development
pnpm sdd:benchmark-retrieval evaluation
```

The replay loads source snapshots, typed relationships, claims, refutations,
and stale revisions through their production stores. Each scenario runs in a
separate project with unrelated catalog entries from its own split. The input
corpus is maintained separately from the scoring labels. A lookup compares
lexical search with a lookup anchored to the scenario's Work Item. Both use
the same query, an explicit any-term lexical match, and a top-five limit.
The graph lookup returns paths and reports current blocking conflicts alongside
the ranked list. Inferred paths can explain a suggestion without making it a
required result.

| Split       | Scenarios | FTS top-five recall | Graph + FTS top-five recall | Mandatory recall | FTS / hybrid p95 |
| ----------- | --------: | ------------------: | --------------------------: | ---------------: | ---------------: |
| Development |        13 |               84.6% |                        100% |             100% |   3.23 / 6.54 ms |
| Evaluation  |         7 |                100% |                        100% |             100% |   3.39 / 6.91 ms |

This local run used Node 24.14.0 and SQLite 3.51.2. Each p95 covers 15
warm queries per scenario, including query planning, visibility checks,
mapping returned records, and graph traversal for the hybrid column. Every
retrieved labeled fact cited its expected snapshot revision and matched its
expected path. Stale fact exclusion and the private and foreign-project
visibility probes passed on both splits. The output records the dataset SHA-256,
split-specific corpus hashes, and the SQLite plan. The plan includes an FTS5
virtual-table match followed by indexed project and revision lookups.

An authorized reviewer can confirm an observation with
`sdd confirm-claim --input claim.json`. The request names an exact subject
revision and current source citations. A typed `comparison` has a key,
a basis identifying the comparable release or environment, and a scalar
value. Confirmed claims can conflict only when their subject, comparison key,
basis, and applicability scopes match. Reviewers can choose which claim to
revise in SDD Review. The revised value must reconcile the reviewed pair,
the decision requires a rationale, and the workflow recompiles context before
advancing. The previous claim revision stays in history.

The replay verifies the local retrieval and provenance pipeline with curated
synthetic observations. It does not establish live Jira retrieval quality,
real repository coverage, or pilot thresholds. The held-out split showed
equal lexical and hybrid recall in this run.

### Conflict quality baseline

Run the production deterministic conflict detector against separately authored
synthetic Claim and Evidence fixtures:

```sh
pnpm sdd:benchmark-conflicts development
pnpm sdd:benchmark-conflicts evaluation
```

The frozen version-one labels cover all four reconciliation categories and
negative cases involving scope, inference, stale or restricted sources,
unreachable subjects, different comparison bases, and supporting evidence.
Each case runs in an isolated SQLite project. A positive prediction must match
the labeled category, blocking severity, and both exact revision references.

| Split       | True positives | False positives | False negatives | True negatives | Precision | Recall |
| ----------- | -------------: | --------------: | --------------: | -------------: | --------: | -----: |
| Development |              4 |               0 |               0 |              2 |      100% |   100% |
| Evaluation  |              4 |               0 |               0 |              8 |      100% |   100% |

The report includes dataset, corpus and detector rule hashes, input records,
predicted conflict references and their citations, error counts, detection
latency, and slices by reconciliation category, severity, scope, epistemic
status, freshness, source type and negative-case reason. Slices may overlap.
Regression tests also alter the labels to confirm that incorrect matches
produce false-positive and false-negative counts.

At a human review checkpoint, an authorized reviewer can submit a conflict
assessment using `sdd conflict-feedback --run ID --input FILE`. The request
includes the current checkpoint, request ID, exact reviewed Context Bundle
and conflict references, disposition (`confirm` or `dismiss`), and rationale.
SDD Review offers the same actions during clarification. The runtime
revalidates the conflict against current knowledge and records the actor,
exact claim/evidence and source references, project configuration, rule
version, and assessment in the run timeline. A repeated request ID with
identical input returns its original result. Feedback preserves the review
checkpoint and the existing blocking determination. A reviewed claim
revision through the existing resolution action records the same audit
references in addition to the superseded and replacement claims.

Projects can opt in to advisory claim review with a new approved manifest
revision containing:

```yaml
conflictSensitivity:
  minimumScore: 75
  maxCandidates: 10
```

The ranker considers comparable typed claim pairs with at least one
provisional claim, and current evidence that refutes inferred or unverified
claims. Both claims must have the same subject, comparison key, basis and
scope. Candidate source revisions and trusted relationship paths must be
visible. The rule assigns ordinal trust scores of 100, 90, 75 and 60 to
confirmed, derived, inferred and unverified claims. A pair receives the
lower score, with ten points deducted if both claims are provisional.
Refuting evidence against a provisional claim receives that claim's score.
The scores describe review priority. The sensitivity accepts a score from
0 through 100 and a candidate limit from 1 through 20.

The current candidate list is available in `sdd review --run ID --json` and
in the SDD Review context panel. Advisory feedback records the rank,
sensitivity, exact candidate and provenance references. It preserves the
Context Bundle and approval readiness. An administrator can disable
advisory review by activating a manifest without `conflictSensitivity`,
including an authorized rollback to an earlier configuration. The
deterministic blocking detector operates independently of this setting.

### Advisory shadow evaluation

```sh
pnpm sdd:benchmark-advisory-conflicts
```

The frozen advisory dataset contains 10 development and 14 evaluation
scenarios with separately authored claim-pair and evidence labels. The
command loads the development fixtures first, sweeps eight sensitivity
thresholds, and selects the highest development F1 (ties favor precision
and then the higher threshold). It then loads the evaluation fixtures
and applies the selected threshold of 75 with a maximum of 20 candidates.
The report includes exact input and source revision pins, dataset and rule
hashes, score-band relevance with Wilson 95% intervals, error reasons,
and the effect of adding ranked candidates to the deterministic baseline.

| Split       | Baseline precision | Baseline recall | Combined precision | Combined recall | Advisory precision | Advisory recall |
| ----------- | -----------------: | --------------: | -----------------: | --------------: | -----------------: | --------------: |
| Development |               100% |           14.3% |              85.7% |           85.7% |              83.3% |           83.3% |
| Evaluation  |               100% |           12.5% |              71.4% |           62.5% |              66.7% |           57.1% |

The baseline and combined columns measure review-worthy findings, including
confirmed blocking conflicts. The advisory columns measure provisional
candidates only. Both splits preserved every deterministic blocking
finding with no false blocking decisions. Each added six items for reviewer
assessment. The holdout produced two false positives (equivalent values
expressed in different units and observations from a different endpoint)
and missed three review-worthy candidates below the selected threshold.

On the local holdout, ten warm queries per scenario yielded a p95 of about
1.27 ms for deterministic detection and 2.82 ms for detection plus ranking.
There were zero external model requests. Score bands are ordinal review
priorities, and their observed relevance estimates are based on very small
synthetic samples. Independent pilot labels and owner review are required
to establish a production threshold. The example manifest is an illustrative
configuration; the benchmark makes no changes to active project settings.

Project administrators can inspect feedback trends for a UTC date range
using `sdd conflict-feedback-report --input FILE --json`. Provide an
inclusive `from` timestamp, exclusive `to` timestamp, and optional
zero-based `offset`. The response returns up to 100 daily cohorts grouped
by exact configuration, detector rule, classification, severity and
advisory sensitivity/rank, plus a pagination indicator. It counts all
recorded feedback actions, the latest confirm/dismiss assessment per
reviewer, run, candidate and UTC day, and authorized resolutions. The
dismissal rate divides dismissed assessments by confirmed and dismissed
assessments. It remains null for cohorts containing resolutions alone.
Unversioned legacy resolutions are counted separately.

Owners can compare the same cohorts across successive windows during a
pilot and inspect the underlying run audits when dismissal rates change.
Feedback is a selective reviewer sample. Its dismissal rate measures
observed feedback, while labeled benchmark reports measure precision
and recall. To disable a sensitivity configuration, activate a validated
manifest revision without the optional setting or use the existing
authorized configuration rollback.

## Runtime adapter evidence

For [E0.1](https://app.notion.com/p/9d65abba56b383f1970981087e8dc8c0), run the Codex App Server and Claude Agent SDK suites from the same pinned checkout:

```sh
node --experimental-strip-types --test sdd-space/server/gateway/runtimes/codex-app-server.test.ts sdd-space/server/gateway/runtimes/claude-sdk.test.ts
```

| Capability         | Codex App Server evidence                                            | Claude Agent SDK evidence                                                     |
| ------------------ | -------------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| Context handoff    | Fake JSONL server receives thread and turn requests                  | Injected SDK receives a prompt and streams turns                              |
| Tool observation   | JSONL events are normalized                                          | SDK tool events and usage are normalized                                      |
| Approval           | Requests and replies correlate through JSONL IDs                     | Permission and question callbacks become durable requests                     |
| Lifecycle          | Resume, steer, interrupt, and forced cleanup through the fake server | Follow-up turns, pending permission cancellation, and SDK failure propagation |
| Execution boundary | Tests verify requested restrictions and rejected configurations      | Tests verify runtime options and workspace policy mapping                     |

Run the adapter contract checks from the repository root:

```sh
node --test --test-isolation=none sdd-space/server/gateway/runtimes/codex-config.test.ts sdd-space/server/gateway/runtimes/codex-app-server.test.ts sdd-space/server/gateway/runtimes/claude-sdk.test.ts
```

On Windows with Node v25.5.0, 36 checks passed and one was skipped. The host
denied file symlink creation. The test verified that the managed home left
`auth.json` absent in that case. Verifying the symlink itself requires a host
that permits file symlinks.

The adapter contract tests use test doubles. The following probes use the
installed runtimes and a deterministic provider on loopback.

```sh
node sdd-space/scripts/sdd-codex-probe.mjs
node sdd-space/scripts/sdd-claude-probe.mjs
```

Both probes carry the same synthetic Context Bundle and Context Session,
validate the returned Agent Ticket with the SDD schema, then close and resume
the runtime session with review feedback. The reports include the runtime
version, adapter source hash, and host platform. Codex also tests an approval
denial and measures the behavior of synthetic filesystem, subprocess,
credential, and loopback canaries. The structured drafts are validated in
the probe and remain fixture outputs.

The [local execution boundary](sdd-local-boundary.md) records the observed
limits and the remaining Gate A decisions.

## Back up and rehearse a migration

[E1.7](https://app.notion.com/p/ba35abba56b383f2a43581c175e56250) stores artifact metadata in workspace SQLite and immutable blobs in the adjacent `sdd-artifacts/` directory. The workspace bundle captures SQLite first and copies the blobs referenced by that snapshot. The restore command verifies both and places them side by side in a new private directory. The blob store verifies SHA-256 on reads. Trusted evidence requires a project-scoped verifier credential and its active workflow lease. Evidence lookup checks the pinned repository, commit, diff, context, and environment.

Run the backup command from the repository root. It reads `SDD_DB` when set and otherwise uses `.sdd-space/workspace.sqlite`. Use an existing private destination directory. The snapshot includes committed data in the SQLite write-ahead log and the command refuses to replace an existing destination.

```sh
mkdir -p .sdd-space
pnpm sdd:backup .sdd-space/pre-upgrade.sqlite
pnpm sdd:backup .sdd-space/pre-upgrade-rehearsal.sqlite
SDD_DB="$PWD/.sdd-space/pre-upgrade-rehearsal.sqlite" pnpm sdd ticket list --json
```

Opening the rehearsal database with the upgraded CLI runs the forward migrations in a transaction. The migration fixture verifies rollback after an injected startup failure and successful retry. Check that the rehearsal contains the expected tickets before upgrading the live database. For recovery, stop all connections to the live database, make a copy of the retained backup in a private directory, and point the previous CLI and server at that copy using `SDD_DB`. Back up attachments and any separately configured vault state using their own storage locations.

To rehearse recovery with artifacts, use new paths under an existing private
parent directory:

```sh
pnpm sdd:backup --bundle .sdd-space/recovery-bundle
pnpm sdd:restore .sdd-space/recovery-bundle .sdd-space/recovery-rehearsal
SDD_DB="$PWD/.sdd-space/recovery-rehearsal/workspace.sqlite" pnpm sdd ticket list --json
```

The database contains the encrypted credential records. Retain the original
vault key through your separate credential recovery procedure. For a
file-backed key, set `SDD_MASTER_KEY_FILE` to the private recovered key
file when starting the restored workspace. For a secret-manager key, supply
`SDD_MASTER_KEY` through that same manager. The bundle covers SQLite
and SDD artifact blobs. Keep the project checkout, configuration files, and
any separately configured attachment stores with your recovery materials.

Run `sdd diagnostics` against the workspace API to inspect queued and running
work, expired leases, human holds, and recently captured context blockers for
the selected project. If the oldest runnable item keeps aging, check whether
its local runner is active. Inspect a held run with `sdd status --run ID` and
its current bundle with `sdd context --run ID`. A worker restart recovers
eligible expired leases through the workflow policy. Use the approved
cancellation or recovery path for effects whose outcome remains uncertain.

SDD migrations live in `sdd/persistence/migrations.ts` and use an append-only ledger. Add new versions at the end of the list and preserve applied versions. Workspace startup applies legacy startup changes and pending SDD migrations in one SQLite write transaction. Repository transactions hold the write lock only for local reads and writes.

## Local source imports and Jira pilot

Use `sdd source-import --input source.json` with `key`, `title`, and `text`,
or pass `--source-file notes.txt` with just the key and title in the JSON file.
The CLI reads UTF-8 text files up to 128 KiB. Reuse the key to refresh a source.
Use `sdd source-inspect --input reference.json` with the returned snapshot
reference to inspect the current or an earlier revision. The snapshot hash pins
the sanitized metadata and the content hash. The raw reference identifies the
stored UTF-8 payload after secret redaction. Updating a source makes previous
pins stale for context compilation.

The Jira pilot uses the local project's administrator session and the existing
workspace credential vault. Put a read-only Atlassian service-account key in
the vault, then run
`sdd jira-sync --input connection.json --issue PILOT-123` from the local
workspace. The connection JSON supplies `id`, `credentialRef`, `cloudId`,
`jiraProject`, `site` as an HTTPS Atlassian origin, and `permissionScope`.
Review the source sharing rules before selecting the project-wide scope
(`[]`). Non-empty source permission scopes restrict results to explicitly
authorized internal lookups. The loopback API currently reads project-wide
sources. The Jira adapter connects only to Atlassian's MCP endpoint, discovers
read tools, and checks the configured Jira project on requests and responses.
[Atlassian authentication setup](https://support.atlassian.com/atlassian-ai-gateway/docs/configure-authentication-via-api-token)
and [supported Jira tools](https://support.atlassian.com/atlassian-ai-gateway/docs/supported-tools/)
describe the required account scopes and administrator settings.

For an authorization failure, confirm the vault reference, token validity,
read scopes, and the service account's access to the configured site and Jira
project. For a rate limit or unavailable response after the bounded retry,
retry the explicit sync later. Visible snapshots report the latest check in
`lastRefresh` and retain their original `fetchedAt`. Connection failures
preserve the last known access decision.

A structured 403 or 404 from the issue tool restricts the local source and its
history for the project. Use
`sdd jira-restrict --input connection.json --issue PILOT-123` to apply the same
restriction locally when upstream access changes while the connector is
unavailable. This requires a project administrator and records an audit event
without contacting Jira. Retrieval, context compilation, and approval reject
citations to the restricted source. The immutable snapshots stay in SQLite.
A later successful explicit refresh can restore access with the current
permission tags. A superseded or older response cannot clear the restriction.

The pilot records eligible comments and attachment metadata returned in the
issue payload. Automatic deletion reconciliation, attachment downloads, and
live validation of Jira's error payloads and credential setup are pending.

## Verified local Git observations

`sdd git-observe --input FILE` links a clean worktree's committed changes to a
current Work Item. Use a developer session and supply the configured
`repository` ID, the exact `workItem` revision, and the base commit SHA as
`baseCommit`. The command reads HEAD and hashes the binary Git diff using
the same local reader as delivery verification. It records the base and head
SHAs, diff hash, configuration revision, and changed paths in a source
snapshot.

Repository configuration can map paths to existing graph modules. Directory
prefixes match whole path components.

```yaml
repositories:
  - id: main
    path: .
    technologyProfile: default
    modulePaths:
      - module: settlement
        path: src/settlement
```

The observed repository and matching module revisions receive derived
`touches` relationships with the Git snapshot as provenance. Unmapped paths
remain in the snapshot. Repeating an identical observation reuses those
revisions. A newer observation makes the previous source stale and removes
its relationships from current traversal. The historical revisions remain
available for authorized inspection. The adapter reads local Git and accepts
up to 500 changed paths per observation.

## Review source changes

When a manual, Jira, or Git source import replaces a stored snapshot, it
creates one Change Ticket for the new revision. The ticket pins the prior
and replacement snapshots and records affected Work Items, decisions,
invariants, and Context Bundles that cite the source. Repeated imports of
identical content reuse the previous result. Source visibility applies to
historical snapshots and references shown in the ticket.

Context discovery pins confirmed intent decisions it reaches through trusted
graph paths. Revising such a decision records a Change Ticket with the prior
and replacement claims and affected captured contexts. The Changes view
compares the two statements and lets an authorized reviewer record a
decision. The old approval remains available for audit. Execution requires
a fresh context and approval for the new inputs.

An authorized reviewer can use `sdd confirm-decision-link --input FILE`
to record or archive a `constrained_by` link to a Decision. To add a link,
supply `operation: "link"`, the link ID, exact `subject` and `decision`
references, and `provenance` citations. Include `reviewed` with the prior
link reference when revising an existing link. To retire an active link,
send `operation: "archive"` and its exact `reviewed` reference.

When a link changes a captured workflow context, a Change Ticket links the
affected run to the old Context Bundle and the exact link revision. This
includes Work Items that reach the decision through a trusted graph path.
Reviewing the change records a disposition. The workflow still requires
reanalysis before execution.

When an approved context cites a verified local Git observation, the
runner checks the prepared checkout, or the configured worktree when no
separate checkout was prepared, at queue and dispatch.
The worktree must be clean and at the observed commit. A different commit
or an unavailable baseline holds the run and appears in the policy audit.
Completion requires the successful dispatch check for that execution
lease. Commits produced after authorized dispatch are covered by the
separate verification and delivery checks.

Use the original `git-observe` input to verify the new commit and refresh
the repository source. This records a Change Ticket for affected contexts
and preserves the earlier observation. Review a new context before
attempting execution against the updated repository.

To isolate an approved execution, put the repository ID in a JSON file as
`{"repository":"main"}` and run `sdd git-prepare --run ID --input FILE`
while the run is queued for execution. A current project developer can
prepare a worktree when the approved Context Bundle pins a verified Git
observation for that repository. The command creates a stable
`sdd/<hash>` branch at the observed commit and returns the path of a
separate checkout beside the workspace. The original checkout must still
match the observed commit and be clean when preparation starts.

The worktree is associated with the run and exact ExecutableTicket,
configuration, and Context Bundle. Retrying returns the same checkout.
When a checkout is prepared, local execution receives its path and local
verification and delivery check the implementation in that checkout.
Use the preparation's `baseCommit` as the base for `sdd verify`.
Invariant waiver requests for the run also use this checkout and base.
The workflow timeline records the branch and base commit.

After verification passes and a delivery approver approves the run's delivery
checkpoint, `sdd git-deliver --run ID --input FILE` records the local Git
delivery. The JSON file contains the repository ID, exact verified `commit`,
and `verificationEvidence` ID. The command checks the approved receipt,
checkout, diff, and managed path policy. It writes a content-addressed delivery
artifact containing the branch, commit, base commit, diff hash, changed paths,
and exact workflow input revisions. A repeated command with the same inputs
returns the existing receipt. Kanban shows it on the run timeline.
The delivery artifact's changed paths must match the hash recorded during the
managed path authorization.
Successful local delivery also records a branch-specific source observation
and the repository and module `touches` edges from the verified diff. This
commits with the delivery event. The source observation used as the checkout
baseline stays current until that checkout is observed again.

The delivery approver can include explicit implementation associations in
the input using `"implementations": [{"implementation":"main","intent": {...}}]`.
The implementation ID must identify the repository or a configured module
touched by the verified diff. The intent is an exact, visible revision
reference included in the approved AgentTicket's graph references. Each
association records the approver's confirmed implementation relationship
with delivery provenance. Kanban exposes the source and relationship pins.

Managed local commit creation uses the isolated worktree. After execution,
stage the intended changes and run `sdd git-commit-prepare --run ID --input FILE`
with the repository ID and a single-line commit `message`. The command pins
the staged tree, exact diff hash, and a candidate commit containing the Work
Item, ExecutableTicket, and Context Bundle references. It leaves the prepared
branch at its original commit.

`sdd verify` runs checks in a separate detached checkout of that candidate.
After verification passes, an authorized delivery approver can run
`sdd git-commit --run ID --input FILE` with the repository ID, candidate
`commit`, and exact `verificationEvidence` ID. The branch advances only if
its staged tree still matches the verified candidate. The approval records
the verification receipt without changing the verified commit SHA.
Delivery review follows this commit approval. Kanban shows the prepared
and approved commit references. The normal delivery flow also accepts
already-committed worktrees verified through the existing path.

Use **Changes** in SDD Review or `sdd changes` to compare snapshots and
inspect affected references. Set `sourceChangeReviewer` in the project
manifest to assign future changes to a project reviewer. The role must have
knowledge confirmation permission. When the assigned reviewer loses that
permission, another eligible project reviewer can record the decision.

The **Changes** tab displays an in-app count of visible, unresolved tickets
the connected reviewer can act on. Kanban refreshes the count while the page
is visible and after a review. **Needs my review** shows the matching queue.
Use **All open changes** to see pending changes assigned to other reviewers,
or **Resolved and dismissed** to see recorded dispositions. The CLI supports
the same views with `sdd changes --filter reviewable|open|resolved|all`.
`sdd change-attention` returns the current actionable count.

The queue uses one entry per replacement revision. A review or dismissal
clears the entry from the actionable count and appears in its audit history.
Unassigned entries are actionable by any eligible reviewer until the first
disposition. A ticket leaves the visible queue when its source or decision
history becomes restricted.

`sdd review-change --change ID --input FILE` accepts the exact replacement
reference as `after`, a `decision` of `reviewed` or `dismissed`, and a
`rationale`. The decision is recorded once. A stale Context Bundle continues
to require reanalysis before execution. The stored historical Context
Bundle and knowledge revisions remain intact.

Use **Inspect archived context** on an affected run in a Change Ticket to
see the captured configuration, workflow, policy, and source revisions.
To recover the captured Context Bundle as JSON, put its exact reference
(`id`, `revision`, and `contentHash`) in a JSON file and call
`sdd replay-context --run ID --input FILE`. Use the reference from the
Change Ticket or from `sdd context --run ID` before a change.
The command verifies the archived bundle and its pinned project
configuration, workflow, and policy. The response lists the exact source
revisions, which can be opened with `sdd source-inspect` when raw imports
exist and the source is still visible.

Replay returns the original selection, including its relationship paths and
conflicts, even after a public source is superseded. The response lists
superseded source pins in `staleSources` as of the time of inspection.
Replay checks current read permissions and hides context that depends on
restricted sources or assertions. New runs pin the graph archive and time
used by context discovery. Replay runs discovery in a temporary in-memory
database with the pinned configuration and original time, then compares its
result to the original bundle. The CLI and Kanban report whether it matched,
differed, or could not be run.

Graph archives are deduplicated by content within each project. Capture is
limited to 4,096 rows and 2 MiB per archive. Replay can still return the
original bundle for older runs or when graph capture exceeds those limits.
Raw source text, live provider responses, and execution environment inputs
remain outside this replay. Replay leaves workflow state unchanged.
