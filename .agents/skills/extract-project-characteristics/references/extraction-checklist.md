# Extraction Checklist

Use the applicable topics for each project. Cover each distinct architecture or feature pattern with representative source and test evidence. For homogeneous modules, document their shared pattern once and index the modules that use it. Record exceptions and missing capabilities at their actual scope.

## Establish the project boundary

- Identify runtimes, package managers and lockfiles, build targets, app/service/library entry points, workspace dependency links, public exports, deployment inputs and generated artifacts.
- Identify applicable nested contributor instructions, design contracts, schema or API specifications, formatter/linter settings, CI commands, and test runner configuration. Check which commands read or modify files.
- Map the projects and units that own implementation, tests and external contracts. Find dependent packages and consumers through imports, build manifests or registrations.

## Follow actual implementation patterns

For each distinct unit or feature type, choose a working example and follow its complete implementation. Examples may include an API route, UI screen, scheduled job, event consumer, library operation, CLI command or migration. Use the project's actual architecture.

Capture the following wherever applicable:

| Topic                   | Evidence to find                                                                                                                                         |
| ----------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Entry and registration  | Route declaration, module/provider registration, public export, command registry, plugin configuration, event subscription or build target               |
| Unit anatomy            | Required versus conditional files, directory ownership, file and symbol naming, responsibility of each component and allowed dependency direction        |
| Request or control flow | Input → validation → orchestration → domain behavior → persistence/integration → output or side effect; include errors and return values                 |
| Reuse and extension     | Existing interfaces, types, schemas, helpers, components, adapters and extension points; show how callers connect to them                                |
| Data and contracts      | Request/response shapes, identifiers, serialization, migrations, transaction boundaries, state transitions, configuration/defaults and error semantics   |
| Cross-cutting behavior  | Authorization, observability, localization, accessibility, asynchronous lifecycle, cancellation or retry behavior where implemented                      |
| Verification            | Test paths, fixtures, test naming, assertion and mocking practices, representative case and actual native command; identify integration and build checks |

Compare an additional independently maintained example when asserting a recurring convention. If only one exists, describe its actual scope and source-backed extension guidance. Cite the file, symbol, configuration key or command that establishes each requirement. Separate observed implementation details from documented or tool-enforced obligations in the rule evidence.

## Capture concrete conventions

For each applicable convention, record the exact pattern an agent should follow, a real example, the scope and the enforcing check or observed source evidence.

- Naming: directory and filename casing, feature/role suffixes, exported types, symbols, functions, methods, props, identifiers, database objects and test cases.
- Module API: import aliases and relative imports, exports and visibility, dependency inversion or injection where used, interfaces, input/output shapes, validation placement and mapping.
- Runtime behavior: transaction and state ownership, error types and response mapping, async cancellation and cleanup, retry/idempotency, authorization, logging and sensitive values where implemented.
- UI: route and component ownership, shared primitives, styling tokens, state/data fetching, loading/error/empty states, interaction and accessibility conventions where present.
- Test and formatting: native runner and source set, fixture construction, assertion and mocking boundaries, command selection, formatter/linter settings, and generated files.

For example, a convention about controller naming should identify the actual suffix, directory, applicable class naming and real examples. A convention about errors should identify the error-producing boundary, shared types or helpers, how callers receive them and the native regression test. Keep detail proportional to the project's actual variation.

## Document two task starting paths

For each supported feature type, record the closest working example and the sequence of source files or registration points to inspect or extend. Identify what must change together, reuse opportunities and the corresponding native test suite. Distinguish mandatory wiring from optional files introduced only by particular requirements.

For maintenance, map the same feature boundaries from a reported behavior or failure to its owning entry point, callers, downstream state/side effects and existing regression tests. Record relevant invariants such as persisted-data compatibility, idempotency, error contracts, authorization or cleanup policies. Identify the smallest behavior-based reproduction and focused check that can reveal the regression. Capture commands for diagnosis and broader verification, including prerequisite services or fixtures.

Keep instructions concrete enough for a developer to enter the code through real paths and symbols. Avoid copying entire source files or framework manuals. If the codebase has no established pattern for a task type, record the gap and its evidence instead of prescribing an architecture.
