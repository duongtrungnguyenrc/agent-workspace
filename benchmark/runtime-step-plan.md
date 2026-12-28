# RT-32 Managed step delivery

**Branch `feat/runtime-agent-workspace` · HEAD `c57c87842f2813ef8a28ad2842541cc418f9a100`**

Planning checkout includes RT-09, RT-31, docs and untracked integrations. Tracked binary diff SHA256 `34e08f114e3bd6634d330a36b6a89d1dae667ac23002cb2101ff6224bc6564b6`. No staged edits. At start and resume compare branch, HEAD, git diff against this commit, index and untracked integrations. Current adapter and SQLite checkpoint paths fit. Reassess material drift and seek renewed approval before changing scope.

## Specification

An assigned implementation agent must receive the current checklist item when work advances and be denied before attempting to skip it. The service retains final authority. Preserve CLI/MCP names, unassigned intake, manual tickets, human gates and SQLite schema (CON-001–006).

- AC1. Install or upgrade owned matchers without replacing other hooks. Inspect ticket_progress_log with step_status, including lazy/eager calls. Plain notes pass through.
- AC2. For an enrolled ticket in implementing, only the assigned implementation actor with a fresh checkpoint can update the first incomplete step by position or title. Deny mismatched ticket, future step and stale session. Recheck on mutation. A denial leaves progress unchanged.
- AC3. After a real move or step update, deliver changed stage context on Claude/Codex PostToolUse or assigned Antigravity PreInvocation. Repeated unchanged observations inject nothing. SessionStart can always restore state. Copilot retains prompt recovery and preflight. Events never advance state.
- AC4. Example plan below. Step 1 must include the assertion, exclude step 2 details and redact credentials. Return null after step 2. Bound output by stage policy. No inferred AC proof.

```md
- [ ] Add a regression test
  AC-1. Assert value() equals 0 before changing production.
- [ ] Return zero
  Replace the constant and replay the native test.
```

## Execution and benchmark

- [x] Characterize CLI setup and managed TDD fixture. Extend tests/cli/agent-hooks.test.ts and tests/sdd/filesystem/tdd-execution.test.ts. Expect missing progress match and missing automatic step delivery on base.
- [x] AC1–2. Upgrade registrations and share the step guard across native preflight and service. Check rejection and allow paths against temporary SQLite and Git.
- [x] AC3–4. Use session checkpoint identity for duplicate suppression. Project only the current item's indented text. Exercise two real progress mutations and fresh CLI processes without manual context refresh.
- [x] Repeat the identical focused suites twice after fixes. Require every assertion green, zero unexpected permits, duplicate injections or leaked test secrets. Compare with Red, review diff, rerun regressions, report failures. Native JSON replay measures adapter behavior only. Real model token reduction and live discovery remain separate trials.
- [ ] Follow up with versioned criterion-to-test mapping, independent review evidence, and native host negative trials. Test missing AC, wrong candidate, same actor and compaction before claiming end-to-end enforcement. No paid runs.

See [results and review](runtime-step-report.md). Human review pending.
