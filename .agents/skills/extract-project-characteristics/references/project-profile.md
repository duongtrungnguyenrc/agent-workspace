# Project Rule File Layouts

Write durable Markdown in the workspace. Use project-relative paths for code evidence and workspace-relative paths for rule documents. Put a short navigation table at the top of each project file, then detailed sections by unit or concern. Use the actual project pattern; omit inapplicable topics.

```text
.agents/project-rules/
  README.md
  backend/
    structure.md
    conventions.md
  apps/web/
    structure.md
    conventions.md
```

## README.md

Call `workspace_config_get({})` and index registered projects by their original path relative to a configured source root. Preserve entries for other projects on refresh.

| Project | Source            | Responsibilities | Required documents                                                       |
| ------- | ----------------- | ---------------- | ------------------------------------------------------------------------ |
| backend | `<configured-source>/backend/` | Invoice API      | [Structure](backend/structure.md), [Conventions](backend/conventions.md) |

Require agents to read both linked files before implementing. Link the index from workspace instructions.

## structure.md

### Start here

Record the repository path, inspected commit, date, relevant dirty changes, stack, entry points and build/test tooling. Show the shortest paths to the relevant detailed sections and representative source for each kind of modification.

| Task                            | Start with                            | Then inspect                                                     | Focused verification              |
| ------------------------------- | ------------------------------------- | ---------------------------------------------------------------- | --------------------------------- |
| Add invoice endpoint            | Example route and registration        | Input schema, service, repository boundary and API contract      | Existing invoice HTTP suite       |
| Investigate invoice calculation | Public handler and calculation symbol | Service callers, input validation, stored values and error paths | Existing service regression suite |

Replace these illustrative entries with real file paths, exported symbols, test paths and commands. Link to sections below to keep the navigation compact.

### Project and unit map

Show an annotated tree of significant directories, entry points, runtime and build boundaries, test roots, generated artifacts and dependencies between units. Include all distinct units within scope. Group units sharing the same architecture and identify exceptions.

For each unit or feature type, include:

- Responsibility, owner boundary, public interfaces and dependency direction.
- Component layout showing directory, normal file-name pattern, when the component is needed and what belongs in it. Include real sibling examples.
- Registration and assembly points, configuration and runtime dependencies, public contract exports and consumers.
- The matching test/fixture layout and generated or maintained assets.

| ID      | Required component location and pattern | Responsibility and when it is needed                         | Evidence                                      |
| ------- | --------------------------------------- | ------------------------------------------------------------ | --------------------------------------------- |
| STR-001 | `http/<resource>.routes.ts`             | Register HTTP endpoints and delegate to the owning feature   | Actual route registration and handler imports |
| STR-002 | `invoice/service.ts`                    | Own invoice orchestration and calculations                   | Service exports, callers and tests            |
| STR-003 | `persistence/invoices.ts`               | Access invoice storage when persistence is required          | Store interfaces and migrations               |
| STR-004 | `tests/invoice.test.ts`                 | Exercise invoice behavior through the native test source set | Runner configuration and suite                |

Assign stable IDs to required placement and boundary rules. The illustrative table explains the content, and the actual project determines which components exist.

### Execution and integration

Trace representative paths through real symbols and files, including registration and the public boundary, data transformation, decisions, persistence and response or side effect where applicable. Identify reverse consumers, shared contracts, error paths and cross-unit dependencies. Show where changes to schemas, routes, config or generated code must propagate.

### Feature implementation

For each distinct kind of feature, give the nearest complete implementation as a reference. Provide the project's typical change sequence with concrete paths or filename patterns, required registration and exports, inputs/outputs, reuse points, conditional files, matching tests and commands. Identify shared consumers or migrations to update when a public contract changes. Cite the governing rule IDs.

### Maintenance

For each meaningful unit or feature type, give the entry point and diagnostic path from an observable issue to the owning implementation, important callers or dependencies, configuration/state and native regression suite. Identify invariants and compatibility boundaries. Explain the applicable reproduction or characterization baseline, focused checks and follow-up regression commands. Cover existing bug fixes, refactors and integration/dependency maintenance where these have different entry points or risks.

## conventions.md

### Start here

Identify the project and revision. Provide a compact index of rule groups with real section links, high-impact rules and their applicability. Include the common setup and focused verification entry points or link to the verification section.

### Mandatory rules

Group actionable rules by concern. Capture concrete requirements for applicable topics in the extraction checklist. Use stable IDs and include real examples, exceptions and verification. Preserve IDs when refreshing.

| ID      | Required rule                                                 | Scope       | Basis                | Evidence / working example                                 | Verification                             |
| ------- | ------------------------------------------------------------- | ----------- | -------------------- | ---------------------------------------------------------- | ---------------------------------------- |
| CON-001 | Pair database schema changes with a migration and schema test | Persistence | Documented, enforced | Migration instructions, existing migration and schema test | Project's migration verification command |

Basis values are **Documented** (applicable instructions), **Enforced** (tool, build or CI), and **Observed** (recurring source practice). Cite the actual enforcing command for enforced rules. Cite independent examples for recurring patterns. Scope single precedents to the unit they describe. Required rules cover evidenced conventions; unsupported patterns and conflicts belong in open items.

Make rules specific enough to choose file names, symbol names, ownership and import direction, schema/validation strategy, error semantics, state and resource handling, configuration, native tests and applicable UI/component practices. Record exceptions where a unit differs, especially where its source set or runtime differs. Reference structure rule IDs instead of restating entire component maps.

### Verification

List the exact setup, focused test, regression, type check, lint, build, integration and smoke commands applicable to each kind of change, with working directory, prerequisites and side effects. Identify fixtures or test IDs, expected failure conditions and the applicable rule IDs. Distinguish discovered commands from executed results. Guide feature work through its native acceptance tests and maintenance through characterization or reproduction plus regression checks.

### Exceptions and open items

For each material exception or unresolved conflict, record its scope, evidence, impact and decision needed. Preserve approved rules during implementation and refresh through explicit extraction or planning. Record material changes by rule ID when refreshing.
