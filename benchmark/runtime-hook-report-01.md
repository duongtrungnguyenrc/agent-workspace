# Runtime hook benchmark: structured intake

**Verdict: partial pass for RH-01.** The managed hook returns compact candidates and a structured pending decision. It does not yet persist human confirmation or gate planning on exact evidence.

Both arms use the same synthetic seeds and evaluator. The control is the preserved working-tree overlay on base `08ac7886b06f642e394a62c744aca817ba457111`, not HEAD alone. The candidate adds compact intake. The evaluator starts the real workspace CLI with Codex-shaped JSON events and an isolated SQLite database for each profile. This is CLI dispatch, not a native Codex session. No provider was called.

```bash
# Run in each executable checkout with the same evaluator.
for profile in clean dense-resolved dense-unresolved; do
  node benchmark/run-retrieval.mjs "$output/$profile" "$profile" --intake
done
node benchmark/run-retrieval.mjs "$output/repeat" dense-resolved --intake
cmp "$output/dense-resolved/results.json" "$output/repeat/results.json"
```

Both rounds retained `results.json`, `trace.ndjson`, and `seed-map.json` in session evidence folders `runtime-intake-01` and `runtime-intake-02`. The latter includes `SHA256SUMS` for all 21 files. The candidate dense-resolved repeat matched the summary byte for byte in both rounds. Round 2 runtime SHA-256: `71d047f27d5400890b4e23e118b80f921523e8236ca057eb7e2995ca185b7b6c`. Evaluator SHA-256: `9a1ca54b3936f4fbefda7921d6e062072d6fbae32a8f8ce09b531ec22ec9ddb8`.

## Results and Review

| Profile          | Named Hit@5, control → candidate | Peak bytes, original six | Peak bytes, seven cases | Structured oracle, seven cases |
| ---------------- | -------------------------------- | ------------------------ | ----------------------- | ------------------------------ |
| Clean            | 3/4 → 4/4                        | 534 → 530                | 6,134 → 530             | 0/7 → 7/7                      |
| Dense resolved   | 0/4 → 4/4                        | 770 → 717                | 6,134 → 717             | 0/7 → 7/7                      |
| Dense unresolved | 0/4 → 4/4                        | 770 → 717                | 6,134 → 717             | 0/7 → 7/7                      |

- Round 1 improved named ranking from `[3,4,2,–]` to `[1,1,1,4]` in the clean profile and from four misses to four rank-one results in both dense profiles. The paired structured oracle was 0/6 → 6/6 per profile. The control lacks the new decision field; its oracle score is not a retrieval success rate.
- Review added a 400-ID case. The first candidate failed the 4,096-byte Red assertion. Round 2 retained the original six cases and bounded explicit results to the first five unique references, in prompt order. The serialized overflow response was 266 bytes per profile, versus 6,134 bytes in the original control. The response reports the full reference count but does not treat those references as validated tickets.
- No tested prompt bound scope or delivered planning evidence in either arm. The no-match control returned zero candidates and requested scope. No human confirmation was exercised. Named fixtures were known tuning inputs, not held-out data.
- `pnpm sdd:test:local`: 4/4, including the overflow regression. `node --test benchmark/run-retrieval.test.mjs`: 2/2.

## Remaining Gates

- **RH-01/RH-04 open:** test durable human confirmation, single explicit feature/task and unknown IDs, held-out EN/VI ranking, and recovery in fresh processes. Only one profile has a repeated summary in each intake round.
- **RH-02/RH-03 open:** candidates are not evidence. Exact revision handoff, stale/conflicting evidence denial and state checks are not verified by this benchmark.
- **RH-05 and native lifecycle not measured:** the replay does not establish a native journey without workflow Markdown. Provider token usage remains unmeasured; no paid runs were approved.

Next hypothesis: a persisted intake handle should recover the same pending decision across processes and allow only the human confirmation surface to bind scope.
