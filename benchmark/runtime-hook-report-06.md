# RT-09 iteration 06 — Managed intake and planning

**Branch** `feat/runtime-agent-workspace` · **Commit** `c57c87842f2813ef8a28ad2842541cc418f9a100` plus the frozen local overlay. [Plan and thresholds](runtime-hook-plan.md#rt-09-continuation-after-report-03) · [Whole-file probe](runtime-hook-report-04.md) · [Document probe](runtime-hook-report-05.md).

## Paired results

Each arm used the same Node v24.14.0 driver with a fresh synthetic checkout, home and SQLite database per profile. Each score below counts distinct conditions once. Repetitions check reproducibility. They do not increase the denominator.

| Planning profile | Frozen control | Digest only | Integrated | Initial pages   | Peak MCP text bytes |
| ---------------- | -------------- | ----------- | ---------- | --------------- | ------------------- |
| Clean            | 8/14           | 10/14       | 14/14      | 3               | 11,254              |
| Dense resolved   | 8/14           | 10/14       | 14/14      | 4               | 11,262              |
| Dense unresolved | 4/4            | 4/4         | 4/4        | Delivery denied | 99                  |

A separate task now measures the tail-only approval attempt, so an incorrect early approval cannot contaminate the fresh-approval check. This explains the one-check difference from the exploratory control in report 04. The control really did approve stale source. The earlier 20/20 from report 03 only measured references and fewer cases.

RH-02-F passed for both tail edits per resolved profile and for a changed HEAD. RH-02-D reconstructed 3/3 original snapshots in each resolved profile plus the large Unicode decision. All 12 additional same-feature backlog snapshots were also present on the dense profile. The check matches the ticket ID and revision ID, requires contiguous offsets and compares the concatenated JSON with the seeded snapshot before the routes update. The fixture contains no sensitive fields. Production redacts documents before slicing. Every measured planning page stayed below 12,288 bytes. The dense case requires more calls and still retrieves adjacent backlog material. It provides no evidence of reduced total token use.

| Intake profile   | Control | Integrated | Named Hit@5 | Recovery | Peak bytes control → integrated |
| ---------------- | ------- | ---------- | ----------- | -------- | ------------------------------- |
| Clean            | 12/15   | 15/15      | 8/8         | 7/7      | 6,915 → 637                     |
| Dense resolved   | 12/15   | 15/15      | 8/8         | 7/7      | 8,387 → 824                     |
| Dense unresolved | 12/15   | 15/15      | 8/8         | 7/7      | 8,387 → 824                     |

RH-01-I exposed three failures per control profile. A task ID and a feature ID both returned a full brief and lacked an actionable decision. An unknown ID exited without a recoverable envelope. The integrated runtime uses the confirmed-scope decision for explicit references, exposes a task ID only for a task, and asks for scope on an unknown ID. Two IDs and 400 IDs both require confirmation. The four additional named prompts were frozen before the explicit-scope fix. All eight named prompts already passed on the control. The ranking algorithm was unchanged.

## Review of actual operations

- In `final-dense-unresolved/trace.ndjson`, calls 158 and 159 rejected handoff and edit. Call 160 read an empty plan. CLI approval 161 exited 2 for the unresolved conflict. Readback 162 was unapproved with an empty specification and plan.
- In `final-dense-resolved/trace.ndjson`, RH-03-P rejected the partial write at 163 and returned an empty plan at 164. The consumed cursor failed at 168. Incomplete approval failed at 183. The changed HEAD failed at 188. A complete refresh permitted approval at 194. A separate tail-only edit failed approval at 200 and left the task unapproved at 201.
- The native CLI regression changes the query on a continuation and resumes the valid cursor in fresh processes. The explicit intake fixture originally created a group by default. It now specifies the task type and tests group and feature selection separately. The evaluator keeps seed maps outside the agent checkout. Planning requests contain the real task ID, query, tracked path and optional event cursor. The evaluator supplies no expected document IDs to the runtime.

## Reproduction

From the workspace root, set `out` to an empty directory. Repeat on an identical candidate using a second empty directory.

```sh
out=$(mktemp -d)
for profile in clean dense-resolved dense-unresolved; do
  node benchmark/run-retrieval.mjs "$out/plan-$profile" "$profile" --planning
  node benchmark/run-retrieval.mjs "$out/intake-$profile" "$profile" --intake
done
```

Inspect `planning.checks`, each `intake[].pass` and `intakeRecovery.pass` in results.json. A successful process exit alone is insufficient. Compare all three fields across repeats and verify peak sizes against raw text in trace.ndjson. Session-local artifacts live under `.sdd-space/rt09.UZnUQ3/`. The `paired`, `paired-tail` and `candidate` directories contain the frozen arms. Use `python3 .sdd-space/rt09.UZnUQ3/audit.py` to verify their manifests and compare the retained results.

| Input                                     | SHA-256                                                            |
| ----------------------------------------- | ------------------------------------------------------------------ |
| Control manifest with final evaluator     | `a529f31f602cadec29fa7d7b9437b8c36715a9dcf37d6cd3703b12bef5bc0774` |
| Digest-only manifest with final evaluator | `8edce3c37d55a50dc37dd442b67fd3bd243b594b3eea16753ddaa42e42bff8a4` |
| Integrated manifest                       | `b0873d1fae991a75272282fa325ec06e375d27c16f057a9d38d0a126398d8060` |
| Evaluator                                 | `d4ae1e3516b9218d8e7b28ec43aff14cd5e458933fc7f69b1332d2dfeadb2d06` |
| Seed                                      | `d262d6f5aff72dabb29518c02b1dc78f58066e4c9d59a7fbe3fd4262ad4b0479` |
| Expander                                  | `8d9eead1c088f5c5f674c26fdd4b7720ac9f85ed45457140a75d706c82b342d1` |
| Original prompt fixture                   | `0da233d490aa9287dc0bd559774ef3edd49d09ef29ba2e6d18df6b33880b1673` |

## Cost and remaining work

Across each entire planning script, including rejected requests and separate probes, the clean control made 7 planning-context calls (66,165 bytes) versus 16 (149,155 bytes) for the candidate. Dense resolved went from 7 (67,940 bytes) to 20 (178,739 bytes). Dense unresolved stayed at one 99-byte rejection. These totals include cases the control cannot exercise. A smaller intake envelope and a bounded page size do not imply lower total input. The next experiment should measure whether an unchanged evidence set can be reused safely between revisions, with stale-source and graph checks retained.

This benchmark demonstrates delivery at the service boundary. It cannot prove a model read the response or establish caller identity. Actor-bound intake, assignment parity across native hosts, and real-model token savings remain open in RT-09. No external provider or rollout trial ran.

## Final verification

The six candidate runs were repeated with fresh state. Planning scores, intake cases, recovery checks and peak bytes matched for each profile. `SHA256SUMS` in the evidence directory covers the retained results, trace files, seed maps and source manifests. Source checks covered the files loaded by the driver and the current implementation. This working-tree run used the native CLI, Git, SQLite and MCP without a delivery commit.

- `pnpm sdd:check` and `pnpm sdd:build` passed. Vite reported chunks larger than 500 kB.
- `pnpm --filter sdd-space test:workspace` passed 73/73. `pnpm sdd:test:contracts` passed 12/12. `node --test benchmark/run-retrieval.test.mjs` passed 3/3.
- `pnpm sdd:test:evaluation` is unavailable because the workspace has no such package script. The benchmark driver and native tests were run directly.
- The first `pnpm sdd:test:local` run passed four tests and timed out at 90 seconds on “simulated agent queries linked decisions and live implementation or review context”. The isolated rerun `NODE_NO_WARNINGS=1 pnpm sdd:test:local` passed all five with the original timeout and assertions.
- `git -c core.whitespace=cr-at-eol diff --check` passed. All six repeated results.json files were byte-identical. All 116 retained artifact digests were verified. The Red and Green checks for this slice used native working-tree tests. Managed Git-snapshot TDD for the slice and human local review remain outstanding.
