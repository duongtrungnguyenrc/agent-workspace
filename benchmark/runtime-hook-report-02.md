# Runtime hook benchmark: durable intake recovery

**Verdict: partial pass for RH-01/RH-04.** A listed scope can be confirmed through the local CLI and recovered by its SQLite handle from a fresh process. This does not yet bind planning operations to an intake or authenticate users independently of the existing local CLI trust boundary.

## Method

The regression `managed intake recovers and confirms only the selected scope across processes` failed on the missing handle before production changes. After the change it passed on the same fixtures. It exercises rejected managed-session confirmation, an out-of-candidate selection, idempotent same-scope confirmation, rejection of a different selection after confirmation, and an unchanged independent pending record.

The paired evaluator uses the same frozen working-tree control as [the previous report](runtime-hook-report-01.md), the same seeds, and the same evaluator revision for both arms. Each profile uses a fresh synthetic SQLite workspace and separate CLI processes. Run from each checkout with a fresh output root:

```bash
for profile in clean dense-resolved dense-unresolved; do
  node benchmark/run-retrieval.mjs "$output/$profile" "$profile" --intake
done
# Repeat all three profiles in the candidate checkout.
for profile in clean dense-resolved dense-unresolved; do
  node benchmark/run-retrieval.mjs "$output/$profile-repeat" "$profile" --intake
  cmp "$output/$profile/results.json" "$output/$profile-repeat/results.json"
done
```

Raw traces retain the exact generated handles; summaries verify recovery using those handles without storing their random values. All three candidate repeats matched byte for byte. The session evidence folder `runtime-intake-03` contains nine results, traces and seed maps with a verified `SHA256SUMS` manifest. Evaluator SHA-256: `ee63d11793b932a85182206c9a8234fad796ac37737e2ae3e2fa8872d853a05d`; runtime SHA-256: `6201a54e18225caa7cc83728f813a8dea8d1163634394e0adb565d2b79514bc7`; schema SHA-256: `5dafc5d5e93460001e9716d5883802444c03a38acea987cbee12515a68d5ee04`.

## Results

| Profile          | Candidate intake | Candidate recovery | Peak envelope: control / previous / candidate |
| ---------------- | ---------------- | ------------------ | --------------------------------------------- |
| Clean            | 7/7              | 7/7                | 6,134 / 530 / 637 bytes                       |
| Dense resolved   | 7/7              | 7/7                | 6,134 / 717 / 824 bytes                       |
| Dense unresolved | 7/7              | 7/7                | 6,134 / 717 / 824 bytes                       |

Recovery checks cover pending recovery, managed-session denial, state unchanged after denial, local confirmation of the exact feature, confirmed recovery, repeat confirmation and independence of a second handle. The control and previous candidate lack handles, so recovery cannot start on them. Named Hit@5 remains 12/12; the overflow envelope is 373 bytes with the handle, below the 4,096-byte limit. Neither listing nor confirming a feature yields task authorization.

Verification: `pnpm sdd:test:local` 5/5; `pnpm --filter sdd-space test:workspace` 67/67; `pnpm sdd:test:contracts` 12/12; `node --test benchmark/run-retrieval.test.mjs` 2/2; `pnpm sdd:check` and `pnpm sdd:build` passed. The build reports a bundle-size warning. The generic contract suite exercises Git-snapshot TDD; this intake's own Red/Green was the public CLI smoke, not a managed snapshot replay for this change.

## Review and Next Hypothesis

The intake record does not contain the raw prompt or native session identifier. Transactional confirmation prevents changing the chosen ticket by replay. The handle is a workspace-local lookup reference, not an authenticated identity; the negative test covers a marked agent session, not arbitrary local processes. Native host restart, actor-bound policy, explicit single-ID and held-out controls, and exact evidence gating remain open. No paid-model trial ran.

Next hypothesis: require a fresh, exact evidence manifest for a managed scope before spec/plan mutation and approval. Test wrong scope, changed evidence revisions, changed Git HEAD and unresolved conflicts against actual writes before removing guidance.
