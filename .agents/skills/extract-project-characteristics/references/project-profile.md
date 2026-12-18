# Project Rule File Layouts

Write these files as durable Markdown in the workspace. Use project-relative paths for code evidence and workspace-relative paths for locating rule files.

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

The directory names above illustrate project keys. Use the actual path of the original project relative to `source/`.

## README.md

List every registered project, its original source path, and links to both rule files. Preserve entries for other projects when refreshing one.

| Project | Source            | Required documents                                                       |
| ------- | ----------------- | ------------------------------------------------------------------------ |
| backend | `source/backend/` | [Structure](backend/structure.md), [Conventions](backend/conventions.md) |

Include a sentence requiring agents to read both documents for each affected project before implementation. Add the index link to the workspace's instructions if necessary.

## structure.md

### Scope and revision

State the repository path, inspected commit, date, dirty-file relevance, technology and build/test tooling. Identify inspection limits.

### Required project structure

Show the actual root and nested units in an annotated tree. For each type of unit, show where each kind of component must live. Document unit ownership, public interfaces, allowed dependency directions, and entry points. Give placement and naming rules stable IDs such as `STR-001`; record path or symbol evidence and scope.

Example component breakdown for a service:

| ID      | Component and example path | Responsibility and required placement                            | Evidence                               |
| ------- | -------------------------- | ---------------------------------------------------------------- | -------------------------------------- |
| STR-001 | `http/router.ts`           | Put HTTP registration and dispatch in the HTTP boundary          | Route registration and handler imports |
| STR-002 | `invoice/service.ts`       | Put invoice orchestration and calculations in its owning service | Service exports, callers and tests     |
| STR-003 | `persistence/invoices.ts`  | Keep invoice storage within the persistence boundary             | Store interfaces and migrations        |
| STR-004 | `tests/invoice.test.ts`    | Place native tests in the established test source set            | Runner configuration                   |

The example is illustrative; derive actual paths and component roles from source. Include relevant internal parts of modules, features, packages or services, and note what belongs in generated outputs. If the codebase uses more than one layout, document each scope.

### Execution and integration

Trace representative request, command, event or build flows across components. Identify configuration, runtime resources, public contracts and build artifacts.

## conventions.md

### Authority and scope

State the source revision and that the following requirements apply to changes in the identified project. Follow repository instructions and approved decisions when evidence conflicts.

### Mandatory rules

Express each requirement as an actionable instruction. Give it a stable ID such as `CON-001`. Cover relevant naming, placement, dependency boundaries, public interfaces, data and configuration, error handling, formatting, test organization, build, release and review.

| ID      | Required rule                                                   | Scope       | Basis                | Evidence and exceptions               |
| ------- | --------------------------------------------------------------- | ----------- | -------------------- | ------------------------------------- |
| CON-001 | Pair database schema changes with a migration and a schema test | Persistence | Documented, enforced | Migration instructions and CI command |

Basis values are **Documented** (applicable instructions), **Enforced** (tool, build or CI), and **Observed** (recurring source practice). Cite multiple independent examples for observed rules and identify material exceptions. The extracted, compatible rules are required for subsequent implementation. Unresolved inconsistencies and unsupported patterns belong in open items, with evidence and the decision required.

### Verification

List commands and working directories for setup, native tests, type check, lint, build and smoke checks. Mark which commands were discovered and which were executed. Identify the applicable rule IDs for verification. For each material exception or open item, record scope, evidence and impact. Keep these records current through explicit extraction or planning refresh; do not remove a rule because the current task violates it.
