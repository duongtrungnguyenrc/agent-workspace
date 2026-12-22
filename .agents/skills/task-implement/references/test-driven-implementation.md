# Test-driven implementation

Each changed behavior needs an observable acceptance criterion and one or more small Red–Green–Refactor cycles. Use the native framework and the actual project runner.

Keep native tests in the target project and follow its test layout. Extend the suite for the affected module when possible. Keep tests with the implementation in Git and exclude them from production artifacts.

The coordinating agent records the criterion, stable case ID, command, test and fixture fingerprint, source snapshot, expected failure and actual result in the ticket progress log. For parallel implementation, each independently assigned behavior follows its own Red–Green–Refactor cycle on the assigned checkout with isolated verification resources where necessary. Return the actual test evidence and checkpoint identities to the coordinating agent. Verify the union of changes on the integrated candidate; package-level tests alone do not establish integrated acceptance. Run the same test after the minimal production change and during refactoring. If the test changes, establish Red again against the preceding production behavior. For behavior-preserving changes, run characterization tests before and after refactoring.

## Design tests around observable failures

- Name the regression the test should catch before writing it. Give each test one observable behavior and derive expected values independently using literals or hand-checked fixtures.
- Exercise the real component at its public boundary. Substitute slow or external operations only where needed, preserve the side effects under test, and assert the component's results. Keep test-only setup and cleanup in test code.
- Before final verification, consider a realistic wrong branch, missing side effect or invalid boundary value. Identify the test that would fail for that change. Ship the tests alongside the implementation.
- Verify the focused case during each cycle. Before local review, run the project's documented regression suites on the final candidate and record any failing test by name, including pre-existing failures.

## Polyglot verification

An existing technology-profile command check can opt in to the per-test result contract:

```yaml
verification:
  - id: focused-tests
    kind: command
    enforcement: block
    program: project-test-adapter
    args: ["focused"]
    cwd: "."
    timeoutMs: 30000
    report: test-cases
    expectedTestIds: ["registration.rejects-empty-email"]
```

Register the adapter executable outside the workspace using the project's existing verifier configuration. The adapter invokes the native runner, emits one JSON object on stdout and maps the exit status to 0 or 1. The report contains stable, unique IDs and case outcomes. Failed cases include the failure category.

```json
{
  "cases": [
    {
      "id": "registration.rejects-empty-email",
      "outcome": "failed",
      "failure": "assertion",
      "assertionId": "empty-email-rejected"
    }
  ]
}
```

Allowed outcomes are `passed`, `failed` and `skipped`. Failed cases require `failure: assertion` or `failure: runner`. Use the native failure details to establish why a test failed. Report setup or collection errors as runner failures. An empty selection, skipped test, missing expected ID, runner failure, or contradictory exit code cannot establish a passing check.

Set `expectedRedAssertion` for planned behavioral cycles. The adapter reports the stable `assertionId` from the assertion that actually failed. A different or missing ID rejects Red. Keep the same case selection at every snapshot, including regression cases run alongside the target test.

Translate native JSON or JUnit XML through a project-owned adapter. The verification executor stores normalized outcomes in its test report artifact for the associated execution snapshot. The ticket records the sequence and review evidence.

## Execute and verify a cycle

Write test code and run the native test before changing production behavior. Preserve a clean Git checkpoint containing only test inputs relative to the cycle base. Preserve a second checkpoint after the minimal implementation. Use disposable verification worktrees to replay those Git snapshots, not as a separate home for test files. The delivery branch follows its normal local review and commit workflow.

Run `pnpm sdd tdd-check --root <final-checkout> --input <execution.json>`:

```json
{
  "criterionId": "AC-1",
  "testId": "registration.rejects-empty-email",
  "expectedRedAssertion": "empty-email-rejected",
  "baseCommit": "<exact commit before writing the test>",
  "red": "/absolute/path/to/test-only-worktree",
  "green": "/absolute/path/to/minimal-implementation-worktree",
  "testFiles": ["src/registration/registration.test.ts"],
  "executable": "/absolute/path/to/registered-test-adapter",
  "args": ["registration.rejects-empty-email"]
}
```

Include all test code, fixtures, test configuration and project-owned adapter files in `testFiles`. The command hashes these files, checks Git ancestry and the test-only diff, and runs the selected native test at all three snapshots. For concurrent cycles in one repository, retain the Red-to-Green commit histories and integrate them in the authorized disposable verification checkout so its clean final candidate descends from every relevant Green. Replay every cycle on the same final candidate and preserve the identical test-input fingerprints. A shared test, fixture, runner or adapter change requires fresh applicable cycle evidence. Verify the final evidence remains bound to the delivery candidate's tree and required ancestry before delivery. Use the Green checkpoint as the final candidate if no refactoring is needed. A nonzero exit blocks verification. Save actual runner results as evidence.

For managed runtime runs, configure `tdd: {criterionId, testId, expectedRedAssertion, testFiles}` on a blocking `test-cases` command check. Supply `tddSnapshots` in the `sdd verify` input, keyed by check ID with `baseCommit`, `red` and `green`. The executor uses the pinned check and registered adapter, replays the cycle against the actual delivery candidate and stores cycle evidence in its test report. Missing snapshots or unsuccessful replay hold verification. The adapter must report outcomes from actual native test execution.
