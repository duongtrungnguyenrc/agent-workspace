---
name: test-driven-development
description: Design native TDD evidence during SDD planning or execute Red–Green–Refactor for approved changes. Use before writing production behavior and when preparing or verifying Git-bound native test evidence.
---

# Test-Driven Development

Use the project's native runner and the actual component at its public boundary. Keep executable tests in the target project alongside the implementation. Use real dependencies whenever practical, and substitute only slow or external boundaries whose side effects are understood. Derive expected values from the contract or a hand-checked fixture.

## Design verification

For a planning assignment, stay read-only. Choose one observable failure per case and name the production mistake it should detect. Map the stable case ID and expected assertion to its acceptance criterion. Check the existing runner and test layout, then specify the exact command, selected cases, fixtures, test configuration, adapter and regression checks. Use a passing characterization case for behavior-preserving work. Return the plan and any uncertainties to the coordinator.

## Execute the approved cycle

Confirm the approved task, write scope, prepared checkout and pinned base before changing it. If the approved command, test inputs, contract or scope must change, return the issue to the coordinator for a revised plan and assignment.

1. **Red.** Write the smallest test that demonstrates the missing behavior. Run the selected native case before changing production code. Observe the expected assertion fail on the real result and save the test-only Git checkpoint. If it passes, check whether it exercises already-correct behavior or misses the intended boundary. Fix setup, collection or assertion mistakes and run it again. A missing or skipped case, runner error, or different failed assertion is insufficient.
2. **Green.** Make the smallest production change that satisfies the test. Rerun the same command and case with identical test inputs. Run the related regression cases and save the passing Git checkpoint. Restore valid Red before continuing if the test inputs or selection change. If production edits are already present, keep them intact and establish Red on the preceding Git snapshot in an authorized disposable checkout.
3. **Refactor.** Improve one thing at a time within scope while the test stays green. Rerun the focused test after each change and the project's regression suite on the candidate. For behavior-preserving work, establish the characterization baseline before refactoring and rerun it afterwards.

Record the case, expected assertion, actual Red and Green results, exact commands, input fingerprints and full Git commit IDs. Report failures by name. For one prepared child task, return the step ID, clean final commit and Red/Green IDs to the coordinator. The coordinator owns integration and replay on the integrated candidate.

Use [native verification](references/native-verification.md) for SDD Space's runner contract, managed review assignment and standalone replay. The approved runtime and native results determine whether verification passes.

Reference for verifying Red before implementation and keeping each cycle small. [Superpowers test-driven-development](https://github.com/obra/superpowers/blob/522986dabe61efd8bee711a6ffe30df679cf6195/skills/test-driven-development/SKILL.md)
