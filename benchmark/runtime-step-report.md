# RT-32 Managed step delivery results

[Plan and ACs](runtime-step-plan.md) · 2026-12-28 · **feat/runtime-agent-workspace** · **c57c87842f2813ef8a28ad2842541cc418f9a100** plus local edits. No published build. Node 24.14.0, pnpm 11.0.9. Candidate fingerprint `7c2c7b60ba84c5f799e1e23c42c4152280e0dad65b29a8b3ca1ecd81ece25072` covers tracked changes and untracked integrations and skills. Reproduce from the repository root.

```sh
{ git diff --binary HEAD; git ls-files --others --exclude-standard sdd-space/integrations .agents/skills | xargs openssl dgst -sha256; } | openssl dgst -sha256
node --test sdd-space/tests/cli/agent-hooks.test.ts sdd-space/tests/sdd/filesystem/tdd-execution.test.ts
```

## Iterations

1. Existing suite passed 7/7. Extended tests failed on both installer matchers and absent injection after move. The pre-edit snapshot included the existing RT-09/31 changes.
2. Installing progress matchers and refreshing by persisted session checkpoint fixed those cases. The negative oracle caught the future step inside a graph snapshot. Removed the duplicate current-ticket plan for implementation before the per-result size check. The fixture passed 7/7. A separate plugin test then caught the missing Copilot matcher and passed after correction.
3. Same candidate passed 8/8 twice with real SQLite, disposable Git worktrees, CLI processes and native TDD. No failed, skipped or cancelled cases. Includes upgrade and reinstall, unmatched tools, step order, plain notes, cross-session staleness, restart, duplicate suppression, redaction, empty checklist and verification. Antigravity tested with lazy and eager tool calls. Session identity is enforced in native preflight. The mutation service checks the assignment, stage, freshness and active step independently. Direct calls have no native session identity.

## Paired Claude Code trial

Claude Code 2.1.181 ran in a temporary home with the runtime plugin, local workspace MCP and a scripted loopback Anthropic-compatible endpoint. On the disposable fixture from the managed TDD test, move the ticket into implementation. Send two tool calls for `ticket_progress_log` with the ticket ID, description `fixture`, status `completed` in `step_status` and step numbers 2 then 1. The third response ends the run. Check SQLite for active step 2. The first call must leave step 1 pending. Distinguish injected text blocks from the MCP tool result. Inspect requests for the assignment token without logging it. The one-off local harness is outside the repository.

| Observation | Prior workspace | RT-32 |
| --- | --- | --- |
| Future instruction visible on first request | Yes | No |
| Invalid update | Rejected by service | PreToolUse denied inactive-step |
| Position 2 in a separate post-tool text block | Absent | Present |
| Assignment token in messages | Absent | Absent |
| Serialized messages at calls 1 / 2 / 3 | 11098 / 11508 / 18853 | 10938 / 11308 / 20901 |
| Sum | 41459 | 43147 |

These are lengths of Python JSON-serialized message arrays with ASCII escaping, including repeated history. No inference cost or token measurement. The sum grew 4.1% in this single pair. The last tool result alone occupied about 6.3k serialized characters. The native hook adds fresh stage context alongside the full MCP mutation response. Do not claim context savings. The first candidate trial also passed denial and recovery. A stricter second trial confirmed the position marker outside tool results.

## Review

CON-001–006. CLI/MCP names and schema retained. Only exact prior generated definitions are upgraded. Hook events do not transition a ticket. Active instructions are indented text limited to 1,500 UTF-16 units with explicit truncation. A missing or stale native session requires prompt recovery or restart. Copilot uses prompt recovery. Antigravity re-evaluates the snapshot at each assigned invocation even when there is no output.

Next, benchmark a compact opt-in mutation result for bound agents alongside the existing full response, with a same-stage delta referencing the last delivered checkpoint. Preserve errors, evidence, and recovery on compaction. Reject any variant that hides required details, skips an active step or worsens cumulative message size. Per-criterion evidence, independent review enforcement, live Codex/Copilot/Antigravity trials of these changes, real model behavior and shell/file controls remain outside this increment.

## Regression evidence

Passed `pnpm install --frozen-lockfile`, `pnpm sdd:check`, `pnpm --filter sdd-space test:workspace` (75/75), `pnpm sdd:test:contracts` (12/12), `pnpm sdd:build` (Vite chunk warning), `node --test benchmark/run-retrieval.test.mjs` (3/3), and `pnpm sdd:test:local` (5/5, experimental SQLite warnings). The separate smoke comparison of one context read against three manual calls does not measure whole conversations.

Ran `node sdd-space/scripts/package-release.mjs` after the UI build and overlaid public docs locally. Packaged Antigravity install, generated intake dispatch and uninstall passed in a temporary workspace. Checked six workflow graphs, 12 skill deliveries within 8192 bytes, 96 links and four diagrams. No user configuration changes. Human review pending.
