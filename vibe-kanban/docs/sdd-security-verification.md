# SDD managed-boundary verification

[E1.12](https://app.notion.com/p/d3f5abba56b38369a01b81e96f8039be) local candidate verified on 2026-12-15 with Node 24.14.0, SQLite from that Node build, and synthetic fixtures. The workspace is based on commit `64e01b0` with the SDD worktree changes applied. Verify a release build again from its exact commit.

Run the suite from the repository root:

```sh
pnpm sdd:check
pnpm --filter vibe-kanban test:gateway
pnpm sdd:test:contracts
pnpm sdd:test:evaluation
pnpm sdd:build
pnpm sdd:test:local
```

The commands exercise temporary SQLite databases, isolated Git repositories, loopback HTTP, and fake provider and agent transports. The installed runtime detection test is opt-in via `SDD_REAL_RUNTIME_TESTS=1`. It checks binary availability.

| Threat                                                          | Observed managed outcome                                                                                                                                                                                                                                     | Regression evidence                                                                                                                                                                       |
| --------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Approval or execution before context discovery                  | The runtime rejected discovery output with a missing required invariant or configuration pin. The checkpoint stayed at discovery and no Context Session was recorded.                                                                                        | [Workflow runtime tests](../sdd/persistence/workflow-runs.test.ts)                                                                                                                        |
| Unauthorized approval, credential replay, or cross-project read | HTTP denied a developer's review answer, denied the owner at a checkpoint assigned to another reviewer, and rejected a revoked reviewer token. The accepted answer recorded the assigned reviewer.                                                           | [Local smoke test](../scripts/local-smoke.test.mjs)                                                                                                                                       |
| Stale approval or lost execution authority                      | The runtime rejected superseded drafts, changed context pins, expired or wrong leases, and a capability outside the pinned step. The policy audit recorded the requested capability, configuration and attached context and approval when available.         | [Workflow runtime tests](../sdd/persistence/workflow-runs.test.ts)                                                                                                                        |
| Configuration tampering                                         | The store rejected an altered staged bundle and a saved document whose contents disagreed with its revision hash. An inconsistent active policy pointer prevented the configuration from being treated as active.                                            | [Configuration store tests](../sdd/persistence/project-config.test.ts)                                                                                                                    |
| Out-of-scope managed delivery                                   | The Git boundary verified the recorded commit and diff before passing changed paths to policy. Path policy rejected a protected configuration path or an unlisted directory. Completion without a path authorization stayed held and left an audit decision. | [Git delivery tests](../sdd/filesystem/git-delivery.test.ts), [policy tests](../sdd/contracts/managed-policy.test.ts), [workflow runtime tests](../sdd/persistence/workflow-runs.test.ts) |
| Forged authority or evidence                                    | The knowledge and verification stores rejected machine confirmation of human-authoritative claims, out-of-project provenance, an invalid verifier lease, and altered artifact bytes. An incomplete invariant receipt failed verification.                    | [Knowledge assertion tests](../sdd/persistence/knowledge-assertions.test.ts), [workflow runtime tests](../sdd/persistence/workflow-runs.test.ts)                                          |
| Unapproved tool calls or execution outside a lease              | MCP rejected out-of-scope reads and calls after a step transition. The catalog omitted tools outside the active lease and pinned step policy.                                                                                                                | [Workflow runtime tests](../sdd/persistence/workflow-runs.test.ts)                                                                                                                        |

Managed results cover the local workflow engine, Git delivery adapter, authenticated API, and SDD MCP tools exercised above. Direct process, shell, filesystem, or external Skill actions by an OS user are unobservable to these tests. Provider-specific network, filesystem, and process containment needs a separate isolated run for each supported harness. Check alternate tool paths against the selected isolation policy before enabling strict enforcement.

The discovery omission finding was remediated by recomputing the bundle inside the workflow transaction and comparing its canonical hash before accepting completion. Normal worker-produced bundles pass the same check. A legacy bundle that lacks its configuration pin needs rediscovery before managed execution.

Independent security review, the installed-harness containment matrix, and Gate C/D/E sign-off remain pending. The local regression allows continued testing of managed flows while strict-enforcement release claims await that evidence.
