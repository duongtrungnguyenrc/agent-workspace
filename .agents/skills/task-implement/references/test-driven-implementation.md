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

Use a project-owned runner that emits structured case results. Example output follows.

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

### Runtime work tickets

For managed edits, list the test paths in both the implementation scope and the pinned policy. Start implementation, write the test and preserve a clean test-only Git snapshot. With the review assignment on that clean commit, run `sdd tdd-check --ticket 42 --phase red`. The runtime uses the current clean review checkout for Red. For an explicitly prepared Red checkout, the agent may also pass `--input /tmp/red.json` containing `{"red":"/absolute/path/to/red"}`. Resume the implementation assignment on the same commit. The expected native assertion unlocks in-scope production edits through supported edit tools. Refresh after a change. A changed test fingerprint, branch, HEAD or reviewer requires fresh Red evidence. The agent prepares the disposable snapshots for final replay from the verified Red and Green commits. Keep snapshot preparation and native replay as separate tool calls. For a bound run, publish the verified final commit through the configured Deliver gates. Ticket-only publication requires human review. A failed or interrupted native replay blocks verification until a successful rerun. The final three-snapshot replay is still required.

Use direct commands. Shell wrappers, arbitrary scripts and external editors can escape hook observation. Hooks cannot sandbox Git or filesystem access. Only runtime evidence unlocks managed verification. Reinstall the plugin or upgrade both event matchers in local copies after updating.

During planning, inspect the scoped repository’s native runner and prepare the exact verification argv for the test the agent will write. Before approval, save it in `command` inside the ticket’s `sdd-tdd` block. Use an absolute executable and checkout-relative arguments. The verifier runs with a minimal environment. Pin test, configuration, fixture and reporter paths in `testFiles`.

```sdd-tdd
{"criterionId":"AC-1","testId":"inventory limit","expectedRedAssertion":"capacity","testFiles":["test/inventory.test.mjs","test/reporter.mjs"],"command":["/absolute/path/to/node","--test","--test-reporter=./test/reporter.mjs","test/inventory.test.mjs"]}
```

The runtime takes the command from the approved plan for automatic and explicit review assignments. A change to the command requires a plan revision and a fresh assignment. For an existing plan without a command, the trusted review assignment may still supply it explicitly. Resume that assignment on the clean final candidate. Run `sdd tdd-check --ticket 42 --red /absolute/path/to/red --green /absolute/path/to/green` with the real ticket ID and review assignment. The agent runs this command directly. To reuse a saved input file, pass `--input` with this JSON shape instead.

```json
{"red":"/absolute/path/to/test-only-worktree","green":"/absolute/path/to/green-worktree"}
```

The runtime checks the expected failure, the passing Green and final results, and the candidate binding. A missing or failed check blocks review. Run the pinned `sdd ticket verify <id>` after replay. Complete agent review and recheck the final candidate before the TDD exit transition.

### Standalone verification

Use `sdd tdd-check --root <final-checkout> --input <execution.json>` for independent replay. It cannot unlock the runtime ticket gate. In a development checkout prefix the command with `pnpm`.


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

If a bound TDD run lacks approved native inputs or its scope needs revision, use [Reopen SDD](../../use-sdd-space/references/tickets.md#tdd). Add the source-specific command to the plan, apply the configured review gate and obtain a fresh assignment.
