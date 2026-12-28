# RT-34 · Runtime logs

**Branch `feat/runtime-agent-workspace` · HEAD `c57c87842f2813ef8a28ad2842541cc418f9a100`**

Before work and on resume compare branch, HEAD, staged and unstaged changes and untracked files against the RT-33 report. Initial digest matched `98f51e85582b7ef64eac022b511907998c9ceb6ab13a216dde7f680cbb93500b`. No staged drift. Existing native dispatch, shared SQLite, protected API, authenticated Socket.IO and lazy React routes fit this scope. Reassess if any boundary changes. CON-001–006 apply.

## Specification

- AC1. After an agent prompt, managed tool preflight, post-action, session event or workspace MCP invocation, show source, ticket when known, event, action, outcome, timestamp and duration. A denied operation must remain denied. Keep raw input, session IDs, credentials, errors and generated content out of the log. Skip irrelevant tools and read-only sessions. Logging failure must preserve runtime behavior.
- AC2. Other processes see committed rows in descending ID order. Protected GET /api/runtime/logs accepts an optional nonnegative safe integer after cursor. Return the latest 2,000 events at most, signal truncation, reject malformed cursors with 400. Retain 10,000 in SQLite. A shared socket announces changes to subscribed views. Recover after disconnect or pause. No duplicate rows or reload of ticket state per log.
- AC3. /runtime shows a live tail, pause, resume, filters, ticket links and accessible detail inspection. Freeze the view during inspection. Handle empty, disconnected and filtered states. Render a fixed-height viewport plus overscan with a bounded client buffer.

## Execution and benchmark plan

1. Exercise the real server and isolated CLI and MCP writers in tests/scripts/local-smoke.test.mjs. Expect the missing endpoint or missing notification to fail first. Add transactional storage, observation at shared adapter boundaries and protected catch-up.
2. Exercise retention, merge and window calculations with node:test under tests/cli and tests/ui/src/lib. Cover overflow, empty, overlap, stale scroll and end-of-list. Implement the virtualized route using the shared app socket.
3. Build and exercise Chromium with a seeded temporary workspace. At 10,000+ writes verify retention, ≤2,000 buffered events and ≤40 mounted rows at 900px height. Check first, middle, last, pause and resume, filtering and mobile. Measure commit-to-visible latency over 10 single writes after warmup. Target p95 under 1.5 s on an idle local server. Review failures, fix and repeat.
4. Run repository regressions and review the full RT-34 overlay before local review. Keep human approval and publication separate.

## Reproduction

Use Node 24, a local Playwright installation with Chromium and a built UI. The browser runner starts and stops only its own loopback server in a temporary workspace. Set PLAYWRIGHT_PATH to the installed Playwright module if it is outside the repository. Optional SHOT is a temporary filename prefix for desktop and mobile images.

```sh
pnpm install --frozen-lockfile
pnpm sdd:check
pnpm sdd:build
node --test sdd-space/tests/cli/runtime-logs.test.ts sdd-space/tests/ui/src/lib/runtime-logs.test.ts
node --test --test-name-pattern='runtime feed|HTTP and MCP' sdd-space/tests/scripts/local-smoke.test.mjs
node benchmark/run-runtime-logs.mjs
pnpm --filter sdd-space test:workspace
pnpm sdd:test:contracts
node --test benchmark/run-retrieval.test.mjs
pnpm sdd:test:local
node sdd-space/scripts/package-release.mjs
git -c core.whitespace=cr-at-eol diff --check
```

## Review iterations

1. Native Red reproduced the absent storage and endpoint, missing window calculation and a direct navigation 404. The server allowlist now includes /runtime. A probe assuming every unknown knowledge search fails was incorrect. The fixture now distinguishes an empty successful search from a missing ticket_get denial.
2. A Codex prompt and mismatched preflight crossed processes. The MCP fixture exercised success and denial on the same workspace. Tests check absence of the prompt and secret marker, assignment token and tool arguments. An unavailable database originally prevented returning the preflight denial. The mismatch decision now precedes best-effort logging and passes the failure fixture.
3. The first Chromium run mounted 18, 23 and 18 rows on a 1440 × 900 viewport. It measured 512 ms p95. A mobile screenshot revealed that the footer fell below the viewport at 390 × 844. A failing browser assertion reproduced it. The view now sizes the scrolling region from available flex space. The benchmark also restarts its server and checks both catch-up during downtime and a subsequent live event.

## Repeated Chromium results

Candidate SHA-256 `d05eab15c35970e88feaf825385b6090ff3334b95e1a8b1b9a7e71613c3f920e`, on the branch and full HEAD above. This includes existing changes. Fingerprint input is the following Bash pipeline. Reports are excluded to avoid a circular hash.

```sh
{
  git diff --binary HEAD
  git ls-files --others --exclude-standard -- sdd-space .agents | LC_ALL=C sort |
    while read -r f; do openssl dgst -sha256 "$f"; done
  openssl dgst -sha256 benchmark/run-runtime-logs.mjs
} | openssl dgst -sha256
```

Chromium 149.0.7827.55 with Node 24.14.0 and production Vite assets. An Antigravity-shaped PreInvocation via CLI warms the actual hook path. The burst and timing probes insert normalized synthetic rows directly into the isolated SQLite file through a second connection. Each timing starts immediately before an autocommit write and ends when Chromium observes the matching ticket in the first DOM row. The timing includes SQLite and the 500 ms server poll. It excludes agent execution. The p95 is the nearest-rank statistic over ten sequential samples after one warmup. It does not measure high-concurrency throughput.

| Run | 12,000 inserts ms | Burst to first row ms | Mounted top / middle / end | p50 ms | p95 ms |
|---|---:|---:|---|---:|---:|
| 2 | 199.1 | 623.8 | 17 / 22 / 17 | 500.1 | 512.6 |
| 3 | 169.1 | 503.4 | 17 / 22 / 17 | 500.4 | 503.7 |

Both runs passed the 1,500 ms latency and 40-row budgets. Each retained 10,000 database rows and 2,000 list entries. Both verified scrolling, pausing, resuming, combined filtering, detail inspection, the ticket link, mobile width and footer, server restart, catch-up and one subsequent live write. No page errors. The lazy runtime route is 4.93 kB gzipped in this build.

## Coverage limits

The runtime feed records normalized callbacks and workspace MCP ticket handlers. The integration test uses real local CLI subprocesses, HTTP, Socket.IO and MCP with simulated harness inputs. It does not prove live registration in an IDE. Standalone shell commands, unrelated tool calls, schema rejections before handler dispatch and read-only sessions are outside the feed. A diagnostic write may be lost on database failure. Filters search the bounded client window. The ticket evidence store remains authoritative.

## Local review

AC1–AC3 passed on the candidate above. Reviewed changes against the preserved RT-33 files. CON-001 and CON-003 cover adapters in cli/agent-native-hook.mjs and sdd/interfaces/mcp-workspace.mjs. CON-002 and CON-004 cover initialization and retention in sdd/persistence. CON-005 keeps logging separate from policy. CON-006 covers the native suites. The server route and socket use existing authentication. Review /runtime through the navigation entry and inspect a blocked search followed by a rejected update. The automated fixture confirms blocked and denied with conflict-open are distinct results.

Install, type checking, UI build, 95 workspace tests, 12 contracts, 3 evaluation tests and 7 local smoke tests passed. Zero skipped. Whitespace passed. Release packaging with the public overlay passed generated Antigravity install, intake and removal, six workflows, twelve skills, four diagrams and 103 links. Vite warned about the main chunk exceeding 500 kB. No separate lint script. Human local review is pending.

## RT-36 · Inline response inspection

**Branch `feat/runtime-agent-workspace` · HEAD `7515db528b486fce60738248bfc0813d0c05a49a`**, same tree as main `3d003d993c086fe8bdfd9e272e1e1b1d555f2cd9`. Verify the branch and local diff against this baseline on resume.

The user requested full output. This supersedes RT-34's exclusion of replies. Store the final adapter response including any text echoed in it, without truncation or extra masking. Existing adapter redaction remains in effect. Limit access to the workspace and its SQLite backups. The 10,000-event retention limit bounds the count, not disk usage. Restart the server before upgrading writers because earlier servers selected every column.

- AC1. Expand one row in place and pause the feed during inspection. Toggle Raw for the response envelope or Formatted for nested JSON. Collapse with the row or Escape. Resume returns to the live head. Keep ticket links, keyboard access, filters and manually paused state.
- AC2. Compare stored JSON with the returned hook and MCP envelopes for successful and denied calls. An empty object is a real output. A missing response, including a pre-upgrade row or a thrown hook exception, has no recorded output. No backfill or inference from ticket state.
- AC3. Keep the feed metadata-only. Fetch `GET /api/runtime/logs/:eventId` on expansion under workspace authentication with no-store. The body contains `output`. A missing or expired event returns 404. Abort obsolete requests. Include the panel height in the virtual window and retain the RT-34 latency and DOM targets.

Run the reproduction commands above. The native tests first reproduced missing response storage, HTTP 404 and incorrect offsets. Chromium first failed on a missing inline disclosure. The revised benchmark compares an Antigravity reply with Raw, checks a historical row, scrolls a 36,000-character fixture on mobile and switches to the final row. Chromium 149 mounted 17, 22 and 17 rows for 12,000 writes. Two runs measured p95 of 508 and 519 ms. The second run delivered the burst in 620 ms. These are local measurements using synthetic data. Separate packaged CLI probes compared all four harness outputs to SQLite including a Copilot reply over 40,000 characters. A protected loopback server returned 401 on the detail route before login.

The final browser repeat explicitly scrolled the mobile output to its end, checked row adjacency, switched to the final item and resumed live updates. It passed with 517 ms p95 and 291 ms burst latency.
