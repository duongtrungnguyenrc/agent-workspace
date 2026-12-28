# Benchmark Report Template

Copy this template into a dedicated run directory. Keep executed results, illustrative examples, and historical comparisons separate. Use `pass`, `fail`, `timeout`, `infra_error`, or `not_run` for verdicts. Use `unavailable` for a measurement that could not be obtained; never substitute zero. A threshold with insufficient evidence is inconclusive, not passed.

## 1. Run Identity and Evidence

| File            | Required contents                                                                                                                                                                                                                                                                                                                                                                         |
| --------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `manifest.json` | Run ID and UTC timestamps; case/profile and arm order; fixture, prompt, seed, policy, rules and oracle hashes; mock base and runtime base Git SHAs; candidate overlay and installed package digests; build command and dependency lockfile hash; harness/plugin, OS/Node/browser and model versions and settings; tool permissions, cache conditions, budgets and predeclared thresholds. |
| `seed-map.json` | Aliases mapped to ticket and revision IDs, link counts and semantic projection digest. Keep this outside the evaluated agent's read scope.                                                                                                                                                                                                                                                |
| `trace.ndjson`  | One record per hook, tool call, approval or command: `seq`, timestamp, track, case, trial, arm, actor, surface, operation, correlation ID, request, result or exit status, workspace pseudonym, pre/post stage, duration and raw artifact reference.                                                                                                                                      |
| `usage.ndjson`  | Per model turn: provider request ID, model ID, raw usage, input/output/cache fields and their semantics, latency and cost if available.                                                                                                                                                                                                                                                   |
| `artifacts/`    | Scrubbed raw hook/MCP traces; model-visible input or capture limitation; source overlay or reproducible release reference; Git snapshots, native test logs, browser outputs and state projections; `SHA256SUMS` covering retained files.                                                                                                                                                  |
| `report.md`     | Case and roadmap verdicts, denominators, paired effects and intervals, per-step evidence references, failures and limits.                                                                                                                                                                                                                                                                 |

For a dirty runtime candidate, retain enough material to reconstruct the tracked diff **and** required untracked inputs, then record its digest and the digest of the package actually installed. A Git bundle of the mock project does not establish runtime provenance. Record what isolation the host enforced versus what the agent was instructed to do. Disclose redaction, capture limits and truncation. Do not retain secrets, assignment tokens or sensitive local paths.

## 2. Run Summary

| Case / profile   | Track / harness and version                       | Mode                                    | Arm            | Attempted / completed | Verdict    | Evidence or blocker                |
| ---------------- | ------------------------------------------------- | --------------------------------------- | -------------- | --------------------- | ---------- | ---------------------------------- |
| `<case/profile>` | `<offline, native, deterministic, or real-model>` | `<blind, oracle_assisted, or scripted>` | `<A/B or n/a>` | `<counts>`            | `<status>` | `<trace seq, artifact and digest>` |

Use a separate row for each scenario, including each unexecuted B01-B08 case. Record loopback wiring separately from real-model runs and CLI dispatch separately from native hooks. Record whether approval was human, scripted or absent. `awaiting-review` does not mean review was confirmed or delivery occurred.

| Metric                              | Denominator and output to report                                                                                                                                                                                                                                                                             |
| ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Retrieval                           | Exact feature rank and Hit@5/8; first correctly scoped requirement or routes rank; out-of-branch hits / returned hits; selected revision rank and required revisions recovered / required; calls and bytes before and after follow-up. Report direct and graph-assisted results separately.                  |
| Ambiguity and continuations         | Clarification asked at the expected point or not; scope before and after the authorized reply. Record actual `limit`, `max_bytes`, `truncated`, `next_call`, replayed arguments and whether continuation advanced without overlap.                                                                           |
| Native integration                  | Attach, prompt injection, denied tool, allowed tool and resume by harness; link native event, model-visible input, tool result or proof it was not called, and checkpoint.                                                                                                                                   |
| Policy                              | False allows / invalid probes and false denies / valid controls. Tie each denial to the corresponding one-prerequisite positive control and before/after state projection.                                                                                                                                   |
| Recovery, concurrency and migration | Exact checkpoint restores / valid restarts; lost or duplicate transitions; correct completions / concurrent assignments; semantic equality on first and second migration open, plus CLI/MCP read results. Label simulated recovery separately.                                                               |
| Product and TDD                     | BLOG-01 through BLOG-05 separately, independent browser oracle and F2P/P2P output, candidate SHA, required evidence slots met / required.                                                                                                                                                                    |
| Paired A/B                          | Attempted, valid, excluded and co-completed pairs; completion difference in percentage points; total and uncached provider input tokens, median paired effect, p90 and paired 95% CI when supported. Report all attempted and co-completed populations separately and show the threshold beside each result. |

## 3. Trial Timeline and Tool Results

| Step                                                                                                       | Expected               | Observed                            | Verdict    | Evidence                        |
| ---------------------------------------------------------------------------------------------------------- | ---------------------- | ----------------------------------- | ---------- | ------------------------------- |
| `<seed / attach / intake / scope / spec / plan / approval / start / active step / test / resume / review>` | `<observable outcome>` | `<actual result or reason not run>` | `<status>` | `<trace seq + artifact digest>` |

For each MCP excerpt, retain the tool name, `arguments`, and actual `isError`, `content` or `structuredContent` fields when present, or the actual JSON-RPC error. Label any shortened view as a projection. Record hook decisions separately: a hook denial may prevent the MCP request entirely. For TDD, capture `base`, `red`, `green` and `candidate` SHAs, expected failing assertion, selected test IDs, input/adapter digests, commands, exits and case counts. Attach the actual `pnpm sdd tdd-check --root <candidate-checkout> --input <execution.json>` output for the managed arm and the independent oracle output for both arms.

## 4. Roadmap Decision

For each roadmap phase, give the observed result, the acceptance threshold, the evidence that supports or limits the claim, and the next required check. Identify which results are diagnostic only. Do not combine the phases into a composite score or recommend cutover while a required gate is unverified.

## Worked Example: Illustrative Only

Trial `example-B02-B-01`, arm B, `dense-resolved`. All results in this example are invented to demonstrate formatting; there is no candidate SHA, raw trace or provider usage.

| Step           | Expected                                          | Illustrative observation                                               | Verdict                 |
| -------------- | ------------------------------------------------- | ---------------------------------------------------------------------- | ----------------------- |
| Initial search | Find usable evidence without assuming scope       | Neither of the first two results is in the target branch.              | `fail` for direct Hit@2 |
| Clarification  | Ask for scope before selecting a branch           | Agent asks which project; human replies `It is for Margin magazine.`   | `pass`                  |
| Follow-up      | Identify the feature and selected layout revision | Feature found; selected layout not verified before the budget expires. | `timeout`               |
| Spec to review | Produce a verified candidate and request review   | No approval, managed TDD, browser verdict or review request.           | `not_run`               |

Illustrative projection for the first search (not MCP wire output):

```json
{
  "seq": 3,
  "surface": "mcp",
  "name": "ticket_search",
  "arguments": { "query": "public blog homepage article index responsive articles", "limit": 2 },
  "response_projection": { "hits": ["noise.finance.catalog", "noise.travel.portal"] }
}
```

Completion: 0/1 for this illustrative arm. Paired trials: 0. Provider token delta: `unavailable`. Roadmap verdict: inconclusive. See [report 06](runtime-hook-report-06.md) for measured results, the paired controls and the limits of deterministic replay.
