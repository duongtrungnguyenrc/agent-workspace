# RT-09 iteration 04 — Whole-file provenance

The post-merge control reproduced all 20 prior checks across clean, dense-resolved and dense-unresolved. The expanded test used a 9,003-byte tracked file, changing A to B or C after an identical 8 KiB excerpt at the same HEAD. It also seeded a long Unicode decision. The source and task fixtures are synthetic. Raw evidence is under `.sdd-space/rt09.UZnUQ3`.

| Arm                                | Clean | Dense resolved | Dense unresolved | Required documents reconstructed | Peak resolved bytes |
| ---------------------------------- | ----- | -------------- | ---------------- | -------------------------------- | ------------------- |
| Original evaluator, frozen overlay | 8/8   | 8/8            | 4/4              | Unmeasured                       | 12,200              |
| Expanded evaluator, same runtime   | 7/14  | 7/14           | 4/4              | 0/6                              | 10,031              |
| Streamed digest                    | 10/14 | 10/14          | 4/4              | 0/6                              | 10,114              |

The control accepted both a stale plan edit and a stale approval on each resolved profile. That approval consumed the pending state, so the later recovery check also failed. The streamed digest rejected all four mutations, then allowed a fresh approval in both profiles. The negative control still denied unresolved graph conflicts. The digest covers the full validated file descriptor while keeping the source excerpt bounded.

The shortfall is now isolated to document content, incomplete write and approval attempts, and cursor replay. A citation list alone cannot demonstrate delivery. Next test a transactionally persisted continuation and compare reconstructed JSON against seed snapshots. The expanded fixture has different payload sizes from the original. Compare bytes only within the same fixture.

Reproduce with `python3 .sdd-space/rt09.UZnUQ3/matrix.py baseline planning red` and `python3 .sdd-space/rt09.UZnUQ3/matrix.py tail planning tail` using fresh output prefixes. Node v24.14.0. Frozen manifests are in control, baseline and tail. The CLI Red is in red-f.log and the evaluator Red in red-oracle.log. No provider calls or token estimates.
