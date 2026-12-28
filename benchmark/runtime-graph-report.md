# RT-33 implementation evidence

[Plan and scenario matrix](runtime-graph-plan.md) · [original observations](runtime-graph-research.md). Branch `feat/runtime-agent-workspace`, HEAD `c57c87842f2813ef8a28ad2842541cc418f9a100` with RT-32 overlay. CON-001–006.

## Iterations

1. Native Red reproduced missing current heads, an unverified supersession clearing the conflict, unchecked candidate writes, percent-only progress and a rejected MCP view parameter. The CLI fixture then passed with explicit delivery, assessment, user resolution and replay checks. Review found metadata reparenting could bypass the gate. A second SQLite connection and direct writes now exercise the guard. Uninitialized progress was null, so the rollback assertion compares to the actual pre-write value.
2. The first paired benchmark failed the dense current requirement oracle. Repeated backlog titles displaced the governing requirement. Weighting the occurrence of query terms in active bodies and prioritizing decisions fixed this case. Current search kept the layout, routes and governing requirement on both clear profiles. The exploratory run measured 71.9% median search savings and 80.3% for two queries plus a brief. These measurements do not include planning, generation or mutation traffic.
3. Review also exercised stale exact endpoints, wrong offset, cross-feature links, supersession cycles, and disjoint versus overlapping numeric intervals. An open conflict must change the next action on an assigned review checkpoint. Rechecking the same commit after a new decision requires fresh verification.

## Reproduce

Use Node 24 and Python with tiktoken 0.14.0 in a temporary environment. From the repository root run the following with a fresh output path for each iteration.

```sh
node benchmark/run-current-graph.mjs /tmp/graph-run.json
python3 benchmark/measure-current-graph.py /tmp/graph-run.json
```

The probe uses isolated SQLite files, a local MCP process, the same seeded calls and the public history and current views. The history path on the candidate shares conflict accounting with current. The pre-change reference is recorded separately in the research report. Agent-authored supersession alone must stay blocked. Only the resolved variant gets a separate local CLI decision. The unresolved variant remains blocked through search and comparison. Offset and mutation behavior are checked in the native suites. Search counts use o200k_base over MCP text. The outdated-only query is excluded from paired savings. Latency measures 30 alternating calls after five warmups per view. Scale is measured directly through the service on 1,000 decision tickets with 20 revisions each under one feature. Timings depend on machine load.

## Review and hardening

4. Extended the paired probe through draft creation, full planning delivery, proposal assessment, one combined specification and plan update, complete refresh and a local approval in two SQLite copies. The exploratory run saved 71.3% on comparable search, 80.0% on retrieval and 46.9% through planning. Clean and dense-resolved required five and seven additional MCP calls per view. The CLI approval succeeded on each copy. The measurement includes repeated MCP output and excludes the human terminal, transport, model generation and seed setup. The proposal comparisons are synthetic fixtures that test delivery and enforcement. They do not grade semantic reasoning.
5. Review reproduced a broken restart on multi-page conflict reads and a retired task still showing clear. Both now have regression tests. Explicit intake previously proposed planning on a blocked task. It now returns the conflict action and exact arguments. Test cases also reproduced terminal cancellation and task-input changes while blocked. The guard now covers both. A follow-up clean draft test caught an overly strict requirement for a proposal before intake. A draft can collect source fields only after the graph clears.
6. The scale probe now records SQLite EXPLAIN QUERY PLAN for the actual revision statements and counts parsed fixture documents outside timed calls. The history reader parses 20,020 documents including the feature. Current search parses zero. SQLite uses the covering ticket/revision index and both link direction indexes. The Vietnamese holdout checks an exact title and current text, plus an obsolete-only query.

## Scope of evidence

- CON-001 and CON-003 cover compatible history calls, current MCP and CLI projections, HTTP and shared hook decisions. Current MCP defaults require explicit `SDD_AGENT_CONTEXT=current`. Native harness prompts and assignment checkpoints still use shared runtime operations.
- CON-002, CON-004 and CON-005 cover SQLite migrations, scoped evidence, transaction checks, assignment freshness and verification drift. Managed task enrollment is the enforcement boundary. Ordinary manual tickets retain their existing workflow. A user decision binds the link and exact head pair. A scope change invalidates the proposal proof. User decisions require the separate local CLI with no managed environment or actor override. This assumes a trusted local operator. An unrestricted local shell can change its environment or edit the database.
- CON-006 covers native tests of the service and clients. Stable cases include the zero-hit contradiction, percent-only update, scope changes, wrong proposal, wrong quote, stale conflict cursor, incomplete delivery, assignment recovery, user decision replay and verification invalidation. The service validates specific citations and structured intervals. Unstructured prose, implied conditions and misleading explanations still need review. A source excerpt alone cannot prove comprehension.
- Counts are tokenizer estimates over full MCP response text. The paired script reports planning arguments separately. This is a controlled retrieval and planning comparison. There are no live model usage claims, harness-wide savings figures or paid model runs. The two views share the same current planning gates. The baseline is the history view on the same candidate.

## Repeated candidate, 2026-12-28

SHA-256 `98f51e85582b7ef64eac022b511907998c9ceb6ab13a216dde7f680cbb93500b` before and after both runs. The branch and HEAD still match the plan. No staged changes. The RT-32 overlay used for planning was present before implementation. No upstream change required an approach revision. Candidate includes local changes outside RT-33. To reproduce the digest with OpenSSL from the same working tree, use Bash at the repository root.

```bash
{
  git diff --binary HEAD
  git ls-files --others --exclude-standard -- sdd-space .agents | LC_ALL=C sort |
    while read -r f; do openssl dgst -sha256 "$f"; done
  openssl dgst -sha256 benchmark/{run-current-graph.mjs,measure-current-graph.py,run-retrieval.mjs,expand-seed.mjs,seed.json}
} | openssl dgst -sha256
```

Both runs passed all paired assertions. Node 24.14.0, SQLite, Python tiktoken 0.14.0, o200k_base. The decision to exclude the obsolete query and blocked profile from paired savings is fixed in the measurement script. Both views must contain the correct current revision on the two counted queries. Three required references must be delivered in full on every planning read. Every zero-hit blocker must survive before resolution. The unresolved profile stays blocked.

| Median reduction in MCP reply tokens | Target | Run 4 | Run 5 |
|---|---:|---:|---:|
| Comparable searches | ≥60% | 71.81% | 71.93% |
| Two searches and brief | ≥40% | 80.08% | 80.20% |
| Including planning, assessment, update and refresh | ≥40% | 46.87% | 47.15% |

| Run | Profile | History p50 / p95 ms | Current p50 / p95 ms | Cumulative history → current tokens |
|---|---|---:|---:|---:|
| 4 | clean | 1.914 / 2.225 | 1.004 / 1.219 | 7,797 → 3,687 |
| 4 | dense-resolved | 3.844 / 4.235 | 1.181 / 1.656 | 12,652 → 7,460 |
| 4 | dense-unresolved | 3.617 / 4.107 | 1.059 / 1.320 | blocked |
| 4 | scale | 217.528 / 256.353 | 27.632 / 28.922 | service only |
| 5 | clean | 1.922 / 2.289 | 1.048 / 1.256 | 7,727 → 3,635 |
| 5 | dense-resolved | 3.696 / 4.101 | 1.214 / 1.512 | 12,627 → 7,407 |
| 5 | dense-unresolved | 3.523 / 3.777 | 1.082 / 1.180 | blocked |
| 5 | scale | 215.497 / 265.870 | 27.423 / 32.413 | service only |

Each p95 is below the history value, satisfying the +10% ceiling. The planning arguments cost 325 tokens for clean and 1,061 for dense-resolved per view on both runs. The separate investigation includes the zero-hit probe, the complete pair and the assessment reply. Dense-resolved took 314 and 329 reply tokens. Dense-unresolved took 311 and 323. These counts exclude the local operator command. The local simulated agent fixture recorded three manual calls at 6,766 bytes and one hook call at 2,634 bytes. It measures a different interaction and is excluded from the graph savings.

## Local review path

The ticket service and runtime are the enforcement points. Inspect `sdd-space/tickets/application/context/current-graph.ts`, `current-knowledge.mjs`, `constraint-overlap.ts`, `sdd-space/sdd/runtime/context/conflict-check.mjs` and the managed mutation calls in `sdd-space/tickets/application/ticket-service.mjs`. The CLI, MCP and HTTP clients share these operations. Check the untracked files explicitly when reviewing a local checkout. The [operator example](../.agents/skills/use-sdd-space/references/knowledge-and-workflow.md#conflict-checks) shows the separate user action.

Run from the repository root on Node 24 with fresh temporary paths for each benchmark.

```sh
pnpm install --frozen-lockfile
pnpm sdd:check
pnpm --filter sdd-space test:workspace
pnpm sdd:test:contracts
node --test benchmark/run-retrieval.test.mjs
pnpm sdd:build
pnpm sdd:test:local
node sdd-space/scripts/package-release.mjs
node benchmark/run-retrieval.mjs /tmp/blocked-planning dense-unresolved --planning
node benchmark/run-retrieval.mjs /tmp/blocked-intake dense-unresolved --intake
git -c core.whitespace=cr-at-eol diff --check
git status --short
```

The dense-unresolved intake replay passed recovery and all explicit prompts. The task prompt took 576 bytes. Managed planning delivery, write and approval were all denied. The denial message took 182 bytes and included zero evidence pages. The original history diagnostic still records a rejected `next_call` using `ticket_id` and a rejected 1 KiB search request. History format remains compatible. Use `id`, `view: "current"` and a search budget of at least 4,096 bytes on MCP. Use the returned cursor only with the same inputs.

Packaging used the built UI and the package script, then copied the public overlay into the isolated release directory. A temporary workspace exercised the generated Antigravity command, intake and uninstall. The packaged workflow comparison verified six graphs, 12 served skills with a largest response of 7,075 bytes, four Mermaid diagrams and 103 links. These are adapter and packaging checks. Live IDE registration, unrestricted shell isolation, real-model behavior and independent human approval are outside this evidence. No delivery or external workspace update was performed.

Final verification passed type checking, 91 workspace tests including 16 current graph cases, 12 contracts and filesystem tests, 3 evaluation tests, 6 local smoke tests, build, packaging and whitespace checks. No skipped tests in these suites. The build reported large chunks over 500 kB. The project has no separate lint or sdd:test:evaluation script. The evaluation command above runs the native benchmark tests. Review corrections were retested on the repeated candidate. Human local review is pending.
