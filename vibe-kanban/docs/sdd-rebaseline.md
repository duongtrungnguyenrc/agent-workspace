# SDD delivery rebaseline

Draft for [E0.6](https://app.notion.com/p/4325abba56b38131b551c1be2436e768), based on the [source inventory](sdd-baseline.md) and the Notion dependency snapshot read on December 14, 2026. Estimates are midpoint **person-days for the complete brownfield task**, including tests and implementation review. They exclude calendar wait for approvals, provider access, and pilot scheduling. Reuse means adopting an existing surface, Refactor means extending an existing implementation, and New means the product capability still needs its own implementation. Owner review is pending.

| Phase | Tasks | Estimated person-days |
| ----- | ----: | --------------------: |
| 0     |     7 |                    25 |
| 1     |    18 |                   115 |
| 2     |    10 |                    68 |
| Total |    35 |                   208 |

## Dependency path

The longest chain in explicit task-to-task Notion dependencies is **83 person-days** under unlimited parallelism. The explicit path to the pilot is **83 person-days**. These figures can exclude sign-off gates expressed at epic level. The Phase 1 epic depends on rebaseline approval and the Phase 2 epic depends on Gate B. Gate A and Gate B still require recorded evidence and owner sign-off. Use the task graph as a lower bound before applying these release gates and staffing constraints.

- [E0.3 Repository baseline](https://app.notion.com/p/8f45abba56b38231b1d7018c09784a58)
- [E0.5 Shared contracts](https://app.notion.com/p/e655abba56b38385bc61810e5091b913)
- [Persistence foundation](https://app.notion.com/p/af85abba56b3820db9fa814b1d26fa77)
- [Identity foundation](https://app.notion.com/p/04a5abba56b383b29ecb812a01ae273b)
- [E1.3 Project configuration](https://app.notion.com/p/87d5abba56b383a6abb501ada90cb3d4)
- [E1.4 Workflow definition](https://app.notion.com/p/ae15abba56b3835a89f68117dc59809f)
- [E1.5 Durable workflow runtime](https://app.notion.com/p/fcf5abba56b3822da59701e1cd721777)
- [E1.6 Governance](https://app.notion.com/p/9845abba56b383a3becd015bcd06b72c)
- [E1.10a Local application API](https://app.notion.com/p/0f25abba56b382a1a72a81dc61e19ed5)
- [E1.10b MCP server](https://app.notion.com/p/05d5abba56b382acaa4601780ab4b845)
- [E1.11 Core verification](https://app.notion.com/p/03a5abba56b3825598560105018e2413)
- [E1.12 Enforcement verification](https://app.notion.com/p/d3f5abba56b38369a01b81e96f8039be)
- [Gate B](https://app.notion.com/p/42f5abba56b3811c83a8cb528732c0b1)
- [Pilot](https://app.notion.com/p/9235abba56b383f49299015934550f93)

## Task estimates

| Ticket                                                                                        | Approach | Person-days | Basis                                                                                           |
| --------------------------------------------------------------------------------------------- | -------- | ----------: | ----------------------------------------------------------------------------------------------- |
| [E0.1 Runtime harness assessment](https://app.notion.com/p/9d65abba56b383f1970981087e8dc8c0)  | Reuse    |           4 | Existing adapters and fixtures; live runtime evidence is still required.                        |
| [E0.2 Local execution boundary](https://app.notion.com/p/b9c5abba56b383078fab81f02286c3f5)    | Refactor |           5 | Reuse vault and runtime policies; verify installed-runtime containment.                         |
| [E0.3 Repository baseline](https://app.notion.com/p/8f45abba56b38231b1d7018c09784a58)         | Reuse    |           3 | Existing pnpm, Express, React and SQLite; retain review and CI verification.                    |
| [E0.4 Context evaluation dataset](https://app.notion.com/p/4d95abba56b38210b374019c45e22cb7)  | New      |           6 | Reuse the scorer and synthetic fixtures; add representative source and repository fixtures.     |
| [E0.5 Shared contracts](https://app.notion.com/p/e655abba56b38385bc61810e5091b913)            | Refactor |           4 | Reuse Zod and the validation surface; complete authority and review contracts.                  |
| [Gate A](https://app.notion.com/p/42f5abba56b3810ba853cd87ae7ff794)                           | Reuse    |           1 | Review and record existing evidence after the runtime assessment.                               |
| [E0.6 Rebaseline](https://app.notion.com/p/4325abba56b38131b551c1be2436e768)                  | Reuse    |           2 | Use the baseline inventory and explicit Notion dependencies.                                    |
| [E1.0 Legacy domain extraction](https://app.notion.com/p/4315abba56b381ecbc44cd1057a3e58b)    | Refactor |           7 | Extract around existing callers and transactional ticket behavior.                              |
| [E1.1 Knowledge Core](https://app.notion.com/p/6f15abba56b383e287408127ecc3efb0)              | Refactor |           9 | Build on SQLite entity and assertion storage; integrate legacy migration and caller boundaries. |
| [E1.10a Local application API](https://app.notion.com/p/0f25abba56b382a1a72a81dc61e19ed5)     | Refactor |           6 | Reuse Express routers and existing local authentication.                                        |
| [E1.10b MCP server](https://app.notion.com/p/05d5abba56b382acaa4601780ab4b845)                | New      |           5 | Use the installed MCP SDK; validate permissions and local transport.                            |
| [E1.10c SDD CLI](https://app.notion.com/p/3d15abba56b3834da5a88149aa2f4836)                   | Refactor |           5 | Use current CLI conventions and call the shared application layer.                              |
| [E1.10d SDD workspace UI](https://app.notion.com/p/a635abba56b38290865b81faf2d8ec94)          | Refactor |           7 | Reuse Kanban, ticket navigation and Agent Console.                                              |
| [E1.11 Core verification](https://app.notion.com/p/03a5abba56b3825598560105018e2413)          | Refactor |           6 | Extend the SQLite, Gateway and smoke suites with the SDD workflow.                              |
| [E1.12 Enforcement verification](https://app.notion.com/p/d3f5abba56b38369a01b81e96f8039be)   | New      |           6 | Add isolated failure cases for the selected execution boundary.                                 |
| [E1.3 Project configuration](https://app.notion.com/p/87d5abba56b383a6abb501ada90cb3d4)       | New      |           6 | Use the schema-first workflow validation and local project pins.                                |
| [E1.4 Workflow definition](https://app.notion.com/p/ae15abba56b3835a89f68117dc59809f)         | Refactor |           6 | Build on v0 schemas; add YAML, transition evaluation and compiler checks.                       |
| [E1.5 Durable workflow runtime](https://app.notion.com/p/fcf5abba56b3822da59701e1cd721777)    | New      |          11 | Share SQLite transaction conventions; integrate Gateway runs and recovery.                      |
| [E1.6 Governance](https://app.notion.com/p/9845abba56b383a3becd015bcd06b72c)                  | Refactor |           8 | Use project authority and runtime options; add scoped execution grants.                         |
| [E1.7 Artifact and evidence store](https://app.notion.com/p/ba35abba56b383f2a43581c175e56250) | New      |           6 | Use SQLite metadata and provenance refs; add immutable bytes and verification bindings.         |
| [E1.8 Trusted rule executor](https://app.notion.com/p/0eb5abba56b38276b6e6011cb3fe3309)       | New      |           7 | Use the local runner boundary and repeatable Finding contracts.                                 |
| [E1.9 Runtime integration](https://app.notion.com/p/e505abba56b383428fc9011defc0f230)         | Refactor |           6 | Reuse Codex/Claude testable adapters; add the selected capability manifest and receipts.        |
| [Gate B](https://app.notion.com/p/42f5abba56b3811c83a8cb528732c0b1)                           | Reuse    |           2 | Review core workflow results and enforcement evidence after the regression suite.               |
| [Identity foundation](https://app.notion.com/p/04a5abba56b383b29ecb812a01ae273b)              | Refactor |           6 | Reuse membership, credential and audit primitives; wire authenticated principals.               |
| [Persistence foundation](https://app.notion.com/p/af85abba56b3820db9fa814b1d26fa77)           | Refactor |           6 | Reuse SQLite and the migration ledger; extend recovery evidence for new records.                |
| [Conflict and clarification](https://app.notion.com/p/0605abba56b383eda9a2816c396b1185)       | New      |           7 | Use the workflow approval and resume primitives.                                                |
| [Context Discovery and Compiler](https://app.notion.com/p/8335abba56b3836b8c2281ce5ac2d20b)   | New      |          10 | Reuse Gateway dispatch context, typed graph reads and evaluation fixtures.                      |
| [E1.2 Context retrieval](https://app.notion.com/p/7485abba56b382f5888b014747d32201)           | New      |           7 | Add FTS5 and graph query planning against the knowledge store.                                  |
| [Git trace](https://app.notion.com/p/6fc5abba56b382889d1101ef423607d0)                        | Refactor |           5 | Reuse Git metadata and PR state; bind graph edges to verified revisions.                        |
| [Invariant registry](https://app.notion.com/p/4a35abba56b382c8a05981d4b8816c82)               | New      |           7 | Use Project Config, Knowledge Core and trusted evidence contracts.                              |
| [MCP capabilities](https://app.notion.com/p/9c25abba56b3837db4f381b9697efd1e)                 | Refactor |           6 | Extend local server tools against existing search, context and permission services.             |
| [Operations](https://app.notion.com/p/6c45abba56b38292b82281fccc00eb7a)                       | Refactor |           6 | Extend Gateway Operations, SQLite backup and existing deployment scripts.                       |
| [Pilot](https://app.notion.com/p/9235abba56b383f49299015934550f93)                            | New      |           8 | Run a local shadow pilot and preserve evidence for owner review.                                |
| [Source connectors](https://app.notion.com/p/e655abba56b383b3a55701e45b4fd95e)                | New      |           6 | Use source snapshots; integrate manual import and the selected Jira MCP pilot.                  |
| [Review and approval UI](https://app.notion.com/p/0ca5abba56b382eab9e301980fa4d118)           | Refactor |           6 | Reuse the existing ticket detail, approval controls and live event stream.                      |

## Decisions pending owner review

- **Pilot knowledge data.** Keep Entity, Claim, Relationship, and Evidence separate. Require project scope, exact revisions and hashes, source citations, independent lifecycle and confidence, and supporting or refuting Evidence references. Include requirements, decisions, invariants, modules, and dependencies in the initial typed graph. Leave symbol-level indexing and inference promotion beyond explicit human confirmation for later phases.
- **Local collaboration.** Use SQLite per workspace. For the pilot, share selected versioned project policy and curated knowledge artifacts through repository review. Define an explicit import/export contract for snapshots and decisions before treating shared data as synchronized. Keep credentials and live run state in each local workspace. Shared-server authority and real-time collaboration remain Phase 4 decisions.
- **Reuse boundaries.** Keep the existing Express application, Gateway runtimes, vault, and Kanban surfaces. Introduce new execution policy and graph services behind application interfaces. Assign schema migration and recovery to Persistence and authoring semantics to Knowledge Core so those deliverables are reviewed once.
