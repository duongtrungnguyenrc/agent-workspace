# Runtime hook benchmark: iteration 0 (2026-12-27)

**Verdict:** control characterized; runtime acceptance not met or not yet measured. This is a deterministic retrieval replay, not a runtime candidate comparison or a model benchmark.

## Provenance and reproduction

- Control: `feat/runtime-agent-workspace`, HEAD `08ac7886b06f642e394a62c744aca817ba457111` with pre-existing local edits. Tracked `git diff --binary HEAD` SHA-256: `162cbbb55e615809a1b7a67078fcf190a1178a0b3dab1764708c42443a8c7996`. SHA-256 of the sorted untracked file checksum listing (baseline benchmark, native integration and setup skill inputs): `936874c16ea9dbdd4d965727d56de1c05b6ac942f6bb5e9b7e38c52503fd3dbb`.
- Environment: macOS, Node `v24.14.0`, pnpm `11.0.9`; fresh workspace, HOME and SQLite per run. Fixture: `behavior-v1`, prompt manifest SHA-256 `0da233d490aa9287dc0bd559774ef3edd49d09ef29ba2e6d18df6b33880b1673` as emitted by the runner. No model or external provider calls.
- Raw evidence: session `files/runtime-baseline-2026-12-27/`, with `results.json`, `trace.ndjson` and `seed-map.json` under each profile. The dense-resolved repeat had byte-identical `results.json`; raw trace byte identity is not claimed.

```bash
out=$(mktemp -d)
node benchmark/run-retrieval.mjs "$out/clean" clean --behavioral
node benchmark/run-retrieval.mjs "$out/dense-resolved" dense-resolved --behavioral
node benchmark/run-retrieval.mjs "$out/dense-unresolved" dense-unresolved --behavioral
node benchmark/run-retrieval.mjs "$out/dense-resolved-repeat" dense-resolved --behavioral
cmp "$out/dense-resolved/results.json" "$out/dense-resolved-repeat/results.json"
```

## Observations

Each ranking cell uses the four named prompts in its profile. Recall@8 is the mean per prompt against the three exact evidence targets. The last column measures a separate, evaluator-scoped two-call diagnostic, not evidence surfaced by the ranked response or automatic scope selection.

| Profile          | Feature Hit@5 untyped / task-parent | Evidence Recall@8 untyped / task-parent | Median ranking bytes untyped / task-parent | Default → bounded two-call bytes |
| ---------------- | ----------------------------------- | --------------------------------------- | ------------------------------------------ | -------------------------------- |
| Clean            | 3/4 / 4/4                           | 83.3% / 0%                              | 10,863.5 / 9,369                           | 16,804 → 16,554                  |
| Dense resolved   | 0/4 / 4/4                           | 50% / 0%                                | 9,838.5 / 28,038.5                         | 26,789 → 21,546                  |
| Dense unresolved | 0/4 / 4/4                           | 50% / 0%                                | 9,838.5 / 28,038.5                         | 26,789 → 21,546                  |

- **RH-01 — ranking proxy only.** Task-parent finds the dense feature but costs 2.85× the median ranking bytes. Clean Vietnamese task-parent ranked the correct feature 4th and suggested a different parent. No-match returned zero candidates in both arms for all profiles. Generic scope received a high-confidence suggestion; this does not constitute permission to bind. Durable intake, explicit confirmation and the 4,096-byte native envelope were not exercised.
- **RH-02 — diagnostic pass; continuation fail.** Bounded brief recovered 3/3 exact revisions in all profiles, with the dense-unresolved run reporting the unresolved contradiction and a blocked diagnostic. Dense two-call bytes fell 19.6%. The dense ranked continuation failed because it supplied `ticket_id` instead of the MCP input `id`; the diagnostic is not proof of a planning mutation or approval gate.
- **RH-03 through RH-05 — not measured here.** No authoritative stage transitions, restart after interruption, host parity, mock code completion, or model tokens measured. These require their own tracks in the [plan](runtime-hook-plan.md).
- **Contract baseline:** `pnpm sdd:test:contracts` passed **12/12**, including the wrong-Red-assertion and managed review gate cases. This was a separate baseline check, not a pass for the new acceptance cases.

| Profile                   | `results.json` SHA-256                                             |
| ------------------------- | ------------------------------------------------------------------ |
| Clean                     | `0048945a50ece74eea76ed67aae7b0ae31a394d0311e96e2a2e7ecacc9a0462c` |
| Dense resolved and repeat | `c3919089b70a18893236cebfec9994296e1f2e2593053cf4e799f4dab335359a` |
| Dense unresolved          | `464aa948ffc881e5d43196e10709e1bac7ce0505b8a6b730468eedd87e77a1ee` |

## Review and next experiment

Do not adopt the raw task-parent response as the prompt payload. The next candidate should use task-parent results internally to project compact candidates, require explicit confirmation for inferred scope, and only then deliver bounded exact evidence. First add controls that prove a convincing generic prompt cannot bind scope and that a compact list cannot count as evidence. This isolates the hypothesis from unrelated ranking changes and from the broken general-purpose continuation. No production edits in this iteration.
