# Runtime hook benchmark: managed planning evidence

**Scope:** partial RH-02/RH-03. This exercise measures managed planning writes and local approval, not actor binding, native host execution, or model token usage.

## Method

`--planning` seeds each synthetic profile through real MCP tools, creates a task under the seeded feature, reads planning context, edits through MCP, and attempts approval from a separate CLI process. The resolved oracle requires the exact seeded requirement, routes decision, and current layout decision, then checks stale graph rejection, refresh, plan revision invalidation, changed HEAD rejection, and successful approval after the final refresh. The unresolved oracle requires denial at handoff, write, and approval. It does not expect a missing-context reason to take precedence over an unresolved conflict.

```bash
for profile in clean dense-resolved dense-unresolved; do
  node benchmark/run-retrieval.mjs "$output/$profile" "$profile" --planning
done
```

Use a fresh directory for each replay. Run the same evaluator and fixtures against the frozen control from [iteration 1](runtime-hook-report-01.md) and repeat all three candidate profiles. The CLI regression also confirmed two meaningful Reds: evidence outside ranked search was absent, and a single update could reparent the task and write a plan using the old scope. It now verifies both denials and successful recovery.

## First Run and Improvement

Both resolved candidates returned all 3 predeclared exact references, and the unresolved candidate denied delivery, writing, and approval. The dense-resolved candidate nevertheless returned 13,633 bytes against the 12,288-byte cap. The runtime was changed to trim optional ranked context first and omit the optional brief only if still necessary. If the remaining required envelope does not fit, the operation fails and rolls back instead of recording incomplete delivery.

## Paired Rerun

| Profile          | Checks: control / candidate | Exact oracle references: control / candidate | Peak bytes: control / candidate |
| ---------------- | --------------------------- | -------------------------------------------- | ------------------------------- |
| Clean            | 5/8 / 8/8                   | 0/3 / 3/3                                    | 10,285 / 10,447                 |
| Dense resolved   | 4/8 / 8/8                   | 0/3 / 3/3                                    | 13,037 / 12,200                 |
| Dense unresolved | 1/4 / 4/4                   | Not scored; delivery must be denied           | 12,172 / 99                     |

The three candidate repeats produced byte-identical summaries. The session evidence directory `runtime-planning-02` contains nine result, trace, and seed-map sets with verified `SHA256SUMS`. Base: `08ac7886b06f642e394a62c744aca817ba457111` plus the documented working-tree changes. Evaluator SHA-256: `23017803b396fd66ef3e62e9a707208fc5b0d72f493f9fc06020d2b1d8ce79c3`; planning runtime SHA-256: `c74453c7f22f075c9637d7de091874565edf40d14ad2173d8d9932156f11431a`.

Final verification: `pnpm sdd:check`, `pnpm sdd:test:contracts` (12/12), `pnpm --filter sdd-space test:workspace` (67/67), `pnpm sdd:test:local` (5/5), `pnpm sdd:build` (existing bundle-size warning), evaluator tests (2/2), and `git -c core.whitespace=cr-at-eol diff --check` passed. The root does not define `sdd:test:evaluation`. The slice's Reds are native CLI failures, not managed Git snapshot evidence for the slice.

## Remaining Gates

- The manifest pins exact references, but it does not prove that each required document was delivered. Stable exact-reference pagination and a completion gate remain open; overlarge required manifests fail closed.
- Required evidence currently selects current, non-superseded requirements and decisions from the scoped feature graph. The dense fixture returns 15 references, including the 3 required by the oracle and 12 same-feature backlog requirements. A policy for excluding unrelated same-feature requirements has not been validated.
- Source provenance detects a changed HEAD or changed delivered excerpt; this iteration does not hash the whole live file beyond its delivered excerpt. Intake-to-planning actor and scope binding is also open.
- Do not use these results to claim rollout readiness, native restart support, or model token savings.
