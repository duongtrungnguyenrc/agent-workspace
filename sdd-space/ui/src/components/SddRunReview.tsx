import { useEffect, useRef, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import type { LocalDeliveryRecord } from "../../../sdd/contracts/artifacts";
import type { ConflictFeedbackRecord } from "../../../sdd/contracts/workflow-runtime";
import {
  runState,
  type EvidenceView,
  type DraftComparison,
  type ReviewAnswer,
  type ConflictFeedback,
  type ReviewClient,
  type SddRef,
  type SddReview,
  type SddTimeline,
  type SourceView,
} from "@/lib/sdd-review";

type Context = NonNullable<SddReview["context"]>;
type Draft = SddReview["drafts"][number];

function revision(ref: SddRef) {
  return `${ref.id} · r${ref.revision}`;
}

function LocalDeliveryDetails({
  record,
  readEvidence,
  readSource,
}: {
  record: LocalDeliveryRecord;
  readEvidence: (id: string) => void;
  readSource: (ref: SddRef) => void;
}) {
  const { delivery, artifact, graph } = record;
  const { binding } = delivery;
  return (
    <section className="grid min-w-0 gap-2 rounded-md border p-3" aria-label="Local Git delivery">
      <h4 className="font-medium">Local Git delivery recorded</h4>
      <dl className="grid gap-2 text-xs">
        {[
          ["Repository", binding.repository],
          ["Branch", delivery.branch ?? "Detached HEAD"],
          ["Base commit", binding.baseCommit],
          ["Delivered commit", binding.commit],
          ["Diff hash", binding.diffHash],
        ].map(([label, value]) => (
          <div key={label}>
            <dt className="text-muted-foreground">{label}</dt>
            <dd className="break-all font-mono">{value}</dd>
          </div>
        ))}
      </dl>
      <div>
        <p className="text-xs text-muted-foreground">Delivery receipt</p>
        <Pin value={artifact} />
      </div>
      <Button
        variant="outline"
        size="sm"
        className="justify-self-start"
        onClick={() => readEvidence(delivery.verificationEvidence)}
      >
        Inspect verification evidence
      </Button>
      {graph ? (
        <details className="min-w-0 rounded-md border p-2">
          <summary className="cursor-pointer font-medium">Delivery knowledge references</summary>
          <div className="mt-2 grid gap-2">
            <Pin value={graph.source} />
            <Button variant="outline" size="sm" className="justify-self-start" onClick={() => readSource(graph.source)}>
              Inspect delivery observation
            </Button>
            {(
              [
                ["Touches", graph.touches],
                ["Confirmed implementation links", graph.implements ?? []],
              ] as const
            ).map(([label, refs]) => (
              <div key={label} className="grid gap-1">
                <p className="font-medium">
                  {label} ({refs.length})
                </p>
                {refs.map((ref) => (
                  <Pin key={ref.id} value={ref} />
                ))}
              </div>
            ))}
          </div>
        </details>
      ) : null}
    </section>
  );
}

export function Pin({ value }: { value: SddRef }) {
  return (
    <span className="grid min-w-0 gap-0.5">
      <span className="break-all">{revision(value)}</span>
      <code className="break-all text-[11px] text-muted-foreground">{value.contentHash}</code>
    </span>
  );
}

function ConflictFeedbackDetails({ audit }: { audit: ConflictFeedbackRecord }) {
  const refs = [
    { label: "Conflict", ref: audit.conflict },
    { label: "Reviewed context", ref: audit.context },
    { label: "Project configuration", ref: audit.configuration },
    { label: "Claim", ref: audit.claim },
    ...(audit.conflictingClaim ? [{ label: "Conflicting claim", ref: audit.conflictingClaim }] : []),
    ...(audit.evidence ? [{ label: "Evidence", ref: audit.evidence }] : []),
    ...(audit.ranking
      ? [
          { label: "Subject", ref: audit.ranking.subject },
          ...audit.ranking.relationshipPath.map((ref) => ({
            label: "Relationship",
            ref,
          })),
        ]
      : []),
    ...audit.sources.map((ref) => ({ label: "Source", ref })),
  ];
  return (
    <div className="grid gap-1">
      <p className="capitalize">
        {audit.disposition} · {audit.severity} · {audit.classification.replaceAll("_", " / ")}
      </p>
      <p className="whitespace-pre-wrap break-words">{audit.rationale}</p>
      <details className="grid min-w-0 rounded-md border p-2">
        <summary className="cursor-pointer font-medium">Conflict feedback references</summary>
        <p className="text-xs text-muted-foreground">Rule {audit.ruleVersion}</p>
        {audit.ranking ? (
          <p className="text-xs text-muted-foreground">
            Rank {audit.ranking.rankScore} · Minimum {audit.ranking.sensitivity.minimumScore} · Scope{" "}
            {audit.ranking.scope.join(", ") || "All"}
          </p>
        ) : null}
        <dl className="grid gap-2">
          {refs.map(({ label, ref }, index) => (
            <div key={index}>
              <dt className="text-xs text-muted-foreground">{label}</dt>
              <dd>
                <Pin value={ref} />
              </dd>
            </div>
          ))}
        </dl>
      </details>
    </div>
  );
}

function Items({ title, values }: { title: string; values: readonly string[] }) {
  if (!values.length) return null;
  return (
    <div className="grid gap-1">
      <h4 className="font-medium">{title}</h4>
      <ul className="grid list-disc gap-1 pl-5">
        {values.map((value, index) => (
          <li key={index} className="whitespace-pre-wrap break-words">
            {value}
          </li>
        ))}
      </ul>
    </div>
  );
}

function CitationList({ citations, onSource }: { citations: Draft["citations"]; onSource: (ref: SddRef) => void }) {
  if (!citations.length) return null;
  return (
    <ul className="grid gap-2">
      {citations.map(({ snapshot, locator }, index) => (
        <li key={index} className="grid gap-1 rounded-md bg-muted/50 p-2 text-xs">
          <span className="break-all">{locator}</span>
          <Pin value={snapshot} />
          <Button size="sm" variant="outline" className="justify-self-start" onClick={() => onSource(snapshot)}>
            Inspect source
          </Button>
        </li>
      ))}
    </ul>
  );
}

function KnowledgeGroup({
  label,
  entries,
  onSource,
}: {
  label: string;
  entries: Context["mandatory"];
  onSource: (ref: SddRef) => void;
}) {
  if (!entries.length) return null;
  return (
    <details className="rounded-md border p-3">
      <summary className="cursor-pointer font-medium">
        {label} ({entries.length})
      </summary>
      <ul className="mt-3 grid gap-3">
        {entries.map((entry) => (
          <li key={entry.ref.id} className="grid gap-2">
            <Pin value={entry.ref} />
            {entry.selectionReason ? <p className="capitalize">{entry.selectionReason}</p> : null}
            {entry.relationshipPath.length ? (
              <p className="break-words text-xs text-muted-foreground">
                {entry.relationshipPath.map(revision).join(" → ")}
              </p>
            ) : null}
            <CitationList citations={entry.citations} onSource={onSource} />
          </li>
        ))}
      </ul>
    </details>
  );
}

function Proposal({ draft, onSource }: { draft: Draft; onSource: (ref: SddRef) => void }) {
  return (
    <div className="grid gap-3 text-sm">
      <Pin value={draft.ref} />
      <p className="whitespace-pre-wrap break-words">{draft.solution}</p>
      <CitationList citations={draft.citations} onSource={onSource} />
      <Items title="Repository observations" values={draft.repositoryObservations.map(revision)} />
      <Items title="Graph references" values={draft.graphReferences.map(revision)} />
      <Items title="Assumptions" values={draft.assumptions} />
      <Items title="Conflicts" values={draft.conflicts} />
      <Items title="Risks" values={draft.risks} />
      <Items title="Acceptance criteria" values={draft.acceptanceCriteria} />
      <Items title="Verification plan" values={draft.verificationPlan} />
      <Items title="Execution plan" values={draft.executionPlan} />
    </div>
  );
}

function RevisionChanges({ previous, current }: { previous: Draft; current: Draft }) {
  function fields(draft: Draft) {
    const refs = (refs: SddRef[]) => refs.map((ref) => `${revision(ref)} · ${ref.contentHash}`).join("\n");
    return {
      Solution: draft.solution,
      Citations: draft.citations.map(({ locator, snapshot }) => `${locator} · ${refs([snapshot])}`).join("\n"),
      "Repository observations": refs(draft.repositoryObservations),
      "Graph references": refs(draft.graphReferences),
      Assumptions: draft.assumptions.join("\n"),
      Conflicts: draft.conflicts.join("\n"),
      Risks: draft.risks.join("\n"),
      "Acceptance criteria": draft.acceptanceCriteria.join("\n"),
      "Verification plan": draft.verificationPlan.join("\n"),
      "Execution plan": draft.executionPlan.join("\n"),
    };
  }
  const before = fields(previous);
  const after = fields(current);
  const changes = (Object.keys(after) as (keyof typeof after)[]).filter((field) => before[field] !== after[field]);
  return (
    <section className="grid gap-3 rounded-md border p-3 text-sm" aria-label="Revision changes">
      <h4 className="font-semibold">Changes from revision {previous.ref.revision}</h4>
      <Pin value={previous.ref} />
      {changes.length === 0 ? <p>No proposal fields changed.</p> : null}
      {changes.map((field) => (
        <div key={field} className="grid gap-2">
          <h5 className="font-medium">{field}</h5>
          <div className="grid gap-2 md:grid-cols-2">
            <div className="min-w-0 rounded-md bg-muted p-2">
              <p className="mb-1 text-xs font-medium">Previous</p>
              <p className="whitespace-pre-wrap break-words">{before[field] || "Empty"}</p>
            </div>
            <div className="min-w-0 rounded-md bg-muted p-2">
              <p className="mb-1 text-xs font-medium">Current</p>
              <p className="whitespace-pre-wrap break-words">{after[field] || "Empty"}</p>
            </div>
          </div>
        </div>
      ))}
    </section>
  );
}

export function SddRunReview({
  client,
  runId,
  refresh,
  onChange,
}: {
  client: ReviewClient;
  runId: string;
  refresh: string;
  onChange: () => void;
}) {
  const [detail, setDetail] = useState<SddReview | null>(null);
  const [events, setEvents] = useState<SddTimeline["events"]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [draftId, setDraftId] = useState("");
  const [comparison, setComparison] = useState<DraftComparison | null>(null);
  const [comparing, setComparing] = useState(false);
  const [reason, setReason] = useState("");
  const [conflictId, setConflictId] = useState("");
  const [candidateId, setCandidateId] = useState("");
  const [candidateReason, setCandidateReason] = useState("");
  const [claimToRevise, setClaimToRevise] = useState("primary");
  const [statement, setStatement] = useState("");
  const [source, setSource] = useState<SourceView | null>(null);
  const [evidence, setEvidence] = useState<EvidenceView | null>(null);
  const [sourceBusy, setSourceBusy] = useState(false);
  const [busy, setBusy] = useState(false);
  const pending = useRef<{ fingerprint: string; requestId: string } | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    Promise.all([client.review(runId, controller.signal), client.timeline(runId, controller.signal)])
      .then(([review, timeline]) => {
        if (controller.signal.aborted) return;
        setDetail(review);
        setDraftId("");
        setComparison(null);
        setConflictId("");
        setCandidateId("");
        setClaimToRevise("primary");
        setSource(null);
        setEvidence(null);
        setEvents(timeline.events);
      })
      .catch((error: Error) => {
        if (!controller.signal.aborted) {
          setDetail(null);
          setError(error.message);
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [client, runId, refresh]);

  async function readSource(ref: SddRef) {
    if (sourceBusy) return;
    setSource(null);
    setSourceBusy(true);
    setError("");
    try {
      setSource(await client.source(ref));
    } catch (error) {
      setError((error as Error).message);
    } finally {
      setSourceBusy(false);
    }
  }

  async function compareDraft(draftId: string) {
    setComparing(true);
    setError("");
    try {
      setComparison(await client.priorDraft(runId, draftId));
    } catch (error) {
      setError((error as Error).message);
    } finally {
      setComparing(false);
    }
  }

  async function readEvidence(id: string) {
    setError("");
    try {
      setEvidence(await client.evidence(runId, id));
    } catch (error) {
      setEvidence(null);
      setError((error as Error).message);
    }
  }

  async function moreEvents() {
    const last = events.at(-1)?.sequence;
    if (!last) return;
    try {
      const next = await client.timeline(runId, AbortSignal.timeout(10_000), last);
      setEvents((current) => [
        ...current,
        ...next.events.filter(({ sequence }) => sequence > (current.at(-1)?.sequence ?? 0)),
      ]);
      if (!next.events.length) setNotice("Timeline is up to date.");
    } catch (error) {
      setError((error as Error).message);
    }
  }

  const draft = detail?.drafts.find(({ ref }) => ref.id === draftId);
  const conflict = detail?.context?.potentialConflicts.find(({ ref }) => ref.id === conflictId);
  const mismatch = conflict?.conflict?.kind === "incompatible_claim_values" ? conflict.conflict : undefined;
  const clarification = detail?.action === "clarify-context";

  const advisory = detail?.conflictCandidates;
  const selectedCandidate = advisory?.candidates.find(({ ref }) => ref.id === candidateId);

  async function recordFeedback(disposition: ConflictFeedback["disposition"], candidate?: SddRef) {
    const ref = candidate ?? conflict?.ref;
    const rationale = (candidate ? candidateReason : reason).trim();
    if (!detail?.canAnswer || !detail.context || !ref || busy || loading || !rationale) return;
    const payload = {
      checkpoint: {
        runId,
        step: detail.run.ordinal,
        version: detail.run.version,
      },
      reviewedContext: detail.context.ref,
      conflict: ref,
      disposition,
      rationale,
    };
    const fingerprint = JSON.stringify(payload);
    if (pending.current?.fingerprint !== fingerprint) pending.current = { fingerprint, requestId: crypto.randomUUID() };
    setError("");
    setNotice("");
    setBusy(true);
    try {
      await client.conflictFeedback(runId, {
        ...payload,
        requestId: pending.current.requestId,
      });
      setNotice(
        candidate
          ? "Advisory conflict feedback recorded."
          : "Conflict feedback recorded. Reconciliation remains required.",
      );
      if (candidate) setCandidateReason("");
      else setReason("");
      pending.current = null;
      onChange();
    } catch (error) {
      setError((error as Error).message);
      onChange();
    } finally {
      setBusy(false);
    }
  }

  async function answer(decision: ReviewAnswer["decision"]) {
    if (!detail?.canAnswer || busy || loading) return;
    if (decision !== "approve" && !reason.trim()) {
      setError("Enter a reason before sending this decision.");
      return;
    }
    if (decision === "reject" && !window.confirm("Reject this checkpoint and hold the workflow?")) return;
    if (
      decision === "approve" &&
      detail.requiresTicket &&
      !window.confirm("Approve the reviewed revisions and authorize the next workflow action?")
    )
      return;
    const { run, context, requiresTicket } = detail;
    const payload: Omit<ReviewAnswer, "requestId"> = {
      checkpoint: { runId, step: run.ordinal, version: run.version },
      decision,
      ...(context && { reviewedContext: context.ref }),
      ...(reason.trim() && { rationale: reason.trim() }),
      ...(decision === "approve" &&
        requiresTicket &&
        (detail.executable ? { executableTicket: detail.executable } : draft ? { reviewedDraft: draft.ref } : {})),
      ...(decision === "approve" &&
        clarification &&
        conflict && {
          conflictResolution: {
            ...(mismatch && {
              reviewedClaim: claimToRevise === "primary" ? mismatch.claim : mismatch.conflictingClaim,
              value: claimToRevise === "primary" ? mismatch.conflictingValue : mismatch.value,
            }),
            conflict: conflict.ref,
            statement: statement.trim(),
            rationale: reason.trim(),
          },
        }),
    };
    const fingerprint = JSON.stringify(payload);
    if (pending.current?.fingerprint !== fingerprint) pending.current = { fingerprint, requestId: crypto.randomUUID() };
    setError("");
    setNotice("");
    setBusy(true);
    try {
      const updated = await client.answer(runId, {
        ...payload,
        requestId: pending.current.requestId,
      });
      setNotice(`Decision recorded. ${runState(updated.state)} · ${updated.step}.`);
      setReason("");
      setStatement("");
      pending.current = null;
      onChange();
    } catch (error) {
      setError((error as Error).message);
      onChange();
    } finally {
      setBusy(false);
    }
  }

  return (
    <section aria-busy={loading} className="grid min-w-0 gap-4">
      {error ? (
        <p role="alert" className="rounded-md border border-destructive/40 p-3 text-sm text-destructive">
          {error}
        </p>
      ) : null}
      {notice ? (
        <p role="status" className="rounded-md border p-3 text-sm">
          {notice}
        </p>
      ) : null}
      {loading && !detail ? (
        <p role="status" className="text-sm text-muted-foreground">
          Loading workflow review…
        </p>
      ) : null}
      {detail ? (
        <>
          <header className="grid gap-2 rounded-lg border bg-card p-4">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="break-words text-lg font-semibold">{detail.item.name}</h2>
              <Badge variant="outline">{runState(detail.run.state)}</Badge>
            </div>
            <p className="text-sm text-muted-foreground">
              {detail.run.step} · Step {detail.run.ordinal} · Checkpoint {detail.run.version}
            </p>
            <Pin value={detail.item.ref} />
            {detail.item.description ? (
              <p className="whitespace-pre-wrap break-words text-sm">{detail.item.description}</p>
            ) : null}
            {detail.item.sources?.map((ref) => (
              <Button
                key={ref.contentHash}
                onClick={() => readSource(ref)}
                variant="outline"
                size="sm"
                className="justify-self-start"
              >
                Source {revision(ref)}
              </Button>
            ))}
          </header>

          {sourceBusy ? (
            <p role="status" className="text-sm text-muted-foreground">
              Loading source…
            </p>
          ) : null}
          {source ? (
            <section className="grid gap-3 rounded-lg border bg-card p-4 text-sm">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="font-semibold">{source.snapshot.title ?? "Source snapshot"}</h3>
                <Button variant="ghost" size="sm" onClick={() => setSource(null)}>
                  Close source
                </Button>
              </div>
              <Pin value={source.snapshot.ref} />
              <p className="break-all text-xs text-muted-foreground">
                {source.snapshot.locator} · {source.freshness}
              </p>
              <pre className="max-h-80 overflow-auto whitespace-pre-wrap break-all rounded-md bg-muted p-3 text-xs">
                {source.text}
              </pre>
            </section>
          ) : null}

          <section className="grid gap-3 rounded-lg border bg-card p-4 text-sm">
            <h3 className="font-semibold">Context bundle</h3>
            {detail.context ? (
              <>
                <Pin value={detail.context.ref} />
                <p className="text-muted-foreground">
                  {detail.contextReady ? "Ready for approval" : "Context requires attention before execution"}
                </p>
                <Items title="Missing context" values={detail.context.missing} />
                <KnowledgeGroup label="Mandatory knowledge" entries={detail.context.mandatory} onSource={readSource} />
                <KnowledgeGroup label="Relevant knowledge" entries={detail.context.relevant} onSource={readSource} />
                <KnowledgeGroup
                  label="Historical references"
                  entries={detail.context.historical}
                  onSource={readSource}
                />
                <KnowledgeGroup
                  label="Inferred suggestions"
                  entries={detail.context.suggestions ?? []}
                  onSource={readSource}
                />
                <KnowledgeGroup label="Conflicts" entries={detail.context.potentialConflicts} onSource={readSource} />
                {advisory ? (
                  <section className="grid min-w-0 gap-2">
                    <h4 className="font-medium">Advisory conflict candidates</h4>
                    <p className="text-xs text-muted-foreground">
                      Minimum rank {advisory.sensitivity.minimumScore} · Up to {advisory.sensitivity.maxCandidates}{" "}
                      candidates
                    </p>
                    {advisory.candidates.length ? (
                      <RadioGroup
                        value={candidateId}
                        onValueChange={setCandidateId}
                        disabled={busy || loading || !detail.canAnswer}
                        aria-label="Advisory conflict candidates"
                        asChild
                      >
                        <ul className="grid gap-2">
                          {advisory.candidates.map((candidate) => (
                            <li key={candidate.ref.id} className="grid gap-2 rounded-md border p-2">
                              <Label
                                htmlFor={`sdd-candidate-${candidate.ref.id}`}
                                className="flex min-w-0 items-start gap-2"
                              >
                                {detail.canAnswer ? (
                                  <RadioGroupItem
                                    id={`sdd-candidate-${candidate.ref.id}`}
                                    value={candidate.ref.id}
                                    className="mt-0.5"
                                  />
                                ) : null}
                                <span className="min-w-0 break-words font-medium">
                                  Rank {candidate.rankScore} · {candidate.classification.replaceAll("_", " / ")}
                                  <span className="block text-xs font-normal text-muted-foreground">
                                    {candidate.claim.id} ({candidate.claimStatus}){" · "}
                                    {candidate.kind === "incompatible_claim_values"
                                      ? `${candidate.conflictingClaim.id} (${candidate.conflictingStatus})`
                                      : candidate.evidence.id}
                                  </span>
                                </span>
                              </Label>
                              {candidate.kind === "incompatible_claim_values" ? (
                                <p className="break-words text-xs">
                                  {candidate.key} · {candidate.basis} · {JSON.stringify(candidate.value)} /{" "}
                                  {JSON.stringify(candidate.conflictingValue)}
                                </p>
                              ) : (
                                <p className="text-xs">Current evidence refutes this provisional claim.</p>
                              )}
                              <details>
                                <summary className="cursor-pointer text-xs font-medium">
                                  Inspect candidate evidence
                                </summary>
                                <div className="grid gap-2 pt-2">
                                  <Pin value={candidate.ref} />
                                  <Pin value={candidate.claim} />
                                  <Pin
                                    value={
                                      candidate.kind === "incompatible_claim_values"
                                        ? candidate.conflictingClaim
                                        : candidate.evidence
                                    }
                                  />
                                  <p className="text-xs text-muted-foreground">Rule {candidate.ruleVersion}</p>
                                  {candidate.relationshipPath.map((ref) => (
                                    <Pin key={ref.contentHash} value={ref} />
                                  ))}
                                  <CitationList citations={candidate.citations} onSource={readSource} />
                                </div>
                              </details>
                            </li>
                          ))}
                        </ul>
                      </RadioGroup>
                    ) : (
                      <p className="text-xs text-muted-foreground">No candidates meet the configured sensitivity.</p>
                    )}
                    {detail.canAnswer && advisory.candidates.length > 0 ? (
                      <>
                        <Label htmlFor="sdd-advisory-rationale">Candidate feedback rationale</Label>
                        <Textarea
                          id="sdd-advisory-rationale"
                          value={candidateReason}
                          maxLength={4000}
                          disabled={busy || loading}
                          onChange={(event) => setCandidateReason(event.target.value)}
                        />
                        <div className="flex flex-wrap gap-2">
                          <Button
                            variant="outline"
                            disabled={busy || loading || !selectedCandidate || !candidateReason.trim()}
                            onClick={() => selectedCandidate && recordFeedback("confirm", selectedCandidate.ref)}
                          >
                            Confirm advisory candidate
                          </Button>
                          <Button
                            variant="outline"
                            disabled={busy || loading || !selectedCandidate || !candidateReason.trim()}
                            onClick={() => selectedCandidate && recordFeedback("dismiss", selectedCandidate.ref)}
                          >
                            Dismiss advisory candidate
                          </Button>
                        </div>
                      </>
                    ) : null}
                  </section>
                ) : null}
                {detail.context.invariantMatrix?.length ? (
                  <ul className="grid gap-2">
                    {detail.context.invariantMatrix.map((entry) => (
                      <li key={entry.invariant.id} className="rounded-md border p-2">
                        <p className="font-medium">{entry.statement}</p>
                        <p className="text-xs text-muted-foreground">
                          {entry.severity} · {entry.applicability.replaceAll("_", " ")} · {entry.reason}
                        </p>
                        <Pin value={entry.invariant} />
                        {entry.applicability === "applicable" && entry.waiverMaxHours ? (
                          <p className="text-xs text-muted-foreground">
                            Administrators can approve an exception for up to {entry.waiverMaxHours} hours.
                          </p>
                        ) : null}
                      </li>
                    ))}
                  </ul>
                ) : null}
              </>
            ) : (
              <p className="text-muted-foreground">No current visible context is available.</p>
            )}
          </section>

          {detail.drafts.length ? (
            <section className="grid gap-3 rounded-lg border bg-card p-4">
              <Label htmlFor="sdd-draft">Agent Ticket revision</Label>
              <Select
                value={draftId}
                disabled={busy || loading}
                onValueChange={(value) => {
                  setDraftId(value === "_none" ? "" : value);
                  setComparison(null);
                }}
              >
                <SelectTrigger id="sdd-draft" className="w-full">
                  <SelectValue placeholder="Select a revision to inspect" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="_none">Select a revision to inspect</SelectItem>
                  {detail.drafts.map(({ ref }) => (
                    <SelectItem key={ref.id} value={ref.id}>
                      {revision(ref)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              {draft ? <Proposal draft={draft} onSource={readSource} /> : null}
              {draft && draft.ref.revision > 1 ? (
                <Button
                  variant="outline"
                  size="sm"
                  disabled={comparing}
                  className="justify-self-start"
                  onClick={() => compareDraft(draft.ref.id)}
                >
                  Compare previous revision
                </Button>
              ) : null}
              {draft && comparison?.current.contentHash === draft.ref.contentHash ? (
                <RevisionChanges previous={comparison.prior} current={draft} />
              ) : null}
            </section>
          ) : null}

          {detail.run.state === "waiting_human" ? (
            <section className="grid gap-3 rounded-lg border bg-card p-4 text-sm">
              <h3 className="font-semibold">Review decision</h3>
              {detail.assignment?.assignee ? <p>Assigned to {detail.assignment.assignee}</p> : null}
              {detail.assignment?.deadline ? (
                <p className={detail.assignment.expired ? "text-destructive" : "text-muted-foreground"}>
                  {detail.assignment.expired ? "Approval window expired" : "Review by"}{" "}
                  <time dateTime={detail.assignment.deadline}>
                    {new Date(detail.assignment.deadline).toLocaleString()}
                  </time>
                </p>
              ) : null}
              {detail.executable ? (
                <div className="grid gap-1">
                  <p className="font-medium">Executable Ticket for delivery</p>
                  <Pin value={detail.executable} />
                </div>
              ) : null}
              {!detail.canAnswer ? (
                <p className="text-muted-foreground">
                  This checkpoint requires{" "}
                  {detail.requiredRole === "delivery_approver" ? "delivery approval permission" : "an approver"}.
                </p>
              ) : (
                <>
                  {clarification && detail.context?.potentialConflicts.length ? (
                    <>
                      <Label htmlFor="sdd-conflict">Conflict to resolve</Label>
                      <Select
                        value={conflictId}
                        disabled={busy || loading}
                        onValueChange={(value) => {
                          setConflictId(value === "_none" ? "" : value);
                          setClaimToRevise("primary");
                        }}
                      >
                        <SelectTrigger id="sdd-conflict" className="w-full">
                          <SelectValue placeholder="Select a conflict" />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="_none">Select a conflict</SelectItem>
                          {detail.context.potentialConflicts
                            .filter((entry) => entry.conflict)
                            .map((entry) => (
                              <SelectItem key={entry.ref.id} value={entry.ref.id}>
                                {entry.conflict?.claim.id} ·{" "}
                                {entry.conflict?.kind === "incompatible_claim_values"
                                  ? entry.conflict.conflictingClaim.id
                                  : entry.conflict?.evidence.id}
                              </SelectItem>
                            ))}
                        </SelectContent>
                      </Select>
                      {mismatch ? (
                        <>
                          <p className="break-words">
                            {mismatch.key} · {mismatch.basis} · {mismatch.classification.replaceAll("_", " / ")}
                          </p>
                          <Label htmlFor="sdd-claim-to-revise">Claim to reconcile</Label>
                          <Select value={claimToRevise} onValueChange={setClaimToRevise} disabled={busy || loading}>
                            <SelectTrigger id="sdd-claim-to-revise" className="w-full">
                              <SelectValue />
                            </SelectTrigger>
                            <SelectContent>
                              <SelectItem value="primary">
                                {mismatch.claim.id} to {JSON.stringify(mismatch.conflictingValue)}
                              </SelectItem>
                              <SelectItem value="alternative">
                                {mismatch.conflictingClaim.id} to {JSON.stringify(mismatch.value)}
                              </SelectItem>
                            </SelectContent>
                          </Select>
                        </>
                      ) : null}
                      <Label htmlFor="sdd-statement">Revised claim statement</Label>
                      <Textarea
                        id="sdd-statement"
                        value={statement}
                        maxLength={20000}
                        disabled={busy || loading}
                        onChange={(event) => setStatement(event.target.value)}
                      />
                    </>
                  ) : null}
                  <Label htmlFor="sdd-reason">Decision rationale</Label>
                  <Textarea
                    id="sdd-reason"
                    value={reason}
                    maxLength={4000}
                    disabled={busy || loading}
                    onChange={(event) => setReason(event.target.value)}
                  />
                  <div className="flex flex-wrap gap-2">
                    {clarification && conflict ? (
                      <div className="flex basis-full flex-wrap gap-2">
                        <Button
                          variant="outline"
                          disabled={busy || loading || !reason.trim()}
                          onClick={() => recordFeedback("confirm")}
                        >
                          Confirm conflict
                        </Button>
                        <Button
                          variant="outline"
                          disabled={busy || loading || !reason.trim()}
                          onClick={() => recordFeedback("dismiss")}
                        >
                          Dismiss candidate
                        </Button>
                        <p className="basis-full text-xs text-muted-foreground">
                          Feedback records the reviewer assessment. Reconcile the claim to clear a blocking conflict.
                        </p>
                      </div>
                    ) : null}
                    {detail.commitApprovalPending ? (
                      <p className="basis-full text-sm text-muted-foreground">
                        Approve the verified commit through the local Git commit command before approving delivery.
                      </p>
                    ) : null}
                    <Button
                      disabled={
                        busy ||
                        loading ||
                        detail.commitApprovalPending ||
                        (detail.requiresTicket && ((!draft && !detail.executable) || !detail.contextReady)) ||
                        (clarification && (!conflict || !statement.trim() || !reason.trim()))
                      }
                      onClick={() => answer("approve")}
                    >
                      {clarification ? "Resolve conflict" : "Approve reviewed checkpoint"}
                    </Button>
                    <Button variant="outline" disabled={busy || loading} onClick={() => answer("changes_requested")}>
                      Request changes
                    </Button>
                    <Button variant="destructive" disabled={busy || loading} onClick={() => answer("reject")}>
                      Reject and hold
                    </Button>
                  </div>
                </>
              )}
            </section>
          ) : null}

          <section className="grid gap-3 rounded-lg border bg-card p-4 text-sm">
            <h3 className="font-semibold">Run timeline</h3>
            {evidence ? (
              <section className="grid gap-2 rounded-md border p-3 text-sm" aria-label="Verification evidence">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h4 className="font-semibold">{evidence.id}</h4>
                  <Button size="sm" variant="ghost" onClick={() => setEvidence(null)}>
                    Close evidence
                  </Button>
                </div>
                <p>
                  {evidence.result} · {evidence.trust.replaceAll("_", " ")} · {evidence.method}
                </p>
                <p className="break-all">
                  Commit <code>{evidence.binding.commit}</code>
                </p>
                <p className="break-all">
                  Diff <code>{evidence.binding.diffHash}</code>
                </p>
                <Pin value={evidence.artifact} />
                {evidence.binding.executable ? (
                  <div className="grid gap-1">
                    <h4 className="font-medium">ExecutableTicket</h4>
                    <Pin value={evidence.binding.executable} />
                  </div>
                ) : null}
                {evidence.checks?.length ? (
                  <div className="grid gap-2">
                    <h4 className="font-medium">Verification checks</h4>
                    {evidence.checks.map((check) => (
                      <details
                        key={check.id}
                        className="rounded-md border px-3 py-2"
                        open={check.outcome === "failed" || check.outcome === "inconclusive"}
                      >
                        <summary className="cursor-pointer break-words">
                          {check.id} · {check.outcome} · {check.enforcement}
                        </summary>
                        <div className="mt-2 grid gap-2">
                          <Pin value={check.verification} />
                          {check.diagnostic ? <p>{check.diagnostic.replaceAll("_", " ")}</p> : null}
                          <Items
                            title="Findings"
                            values={check.findings.map(({ path, line, message, remediation }) =>
                              [path && (line ? `${path}:${line}` : path), message, remediation]
                                .filter(Boolean)
                                .join(" · "),
                            )}
                          />
                          {check.findingCount > check.findings.length ? (
                            <p>
                              Showing {check.findings.length} of {check.findingCount} findings
                            </p>
                          ) : null}
                        </div>
                      </details>
                    ))}
                  </div>
                ) : null}
                <Items
                  title="Invariant results"
                  values={
                    evidence.compliance?.map((entry) =>
                      [
                        `${revision(entry.invariant)} · ${entry.state.replaceAll("_", " ")}`,
                        entry.waiver &&
                          `${entry.waiver.approver} · Expires ${new Date(entry.waiver.expiresAt).toLocaleString()}`,
                        entry.waiver?.rationale,
                      ]
                        .filter(Boolean)
                        .join("\n"),
                    ) ?? []
                  }
                />
              </section>
            ) : null}
            <ol className="grid divide-y">
              {events.map((event) => (
                <li key={event.sequence} className="grid gap-1 py-2">
                  <div className="flex flex-wrap gap-x-2">
                    <span className="font-medium capitalize">
                      {event.type.replaceAll(".", " ").replaceAll("_", " ")}
                    </span>
                    <time className="text-xs text-muted-foreground" dateTime={event.occurredAt}>
                      {new Date(event.occurredAt).toLocaleString()}
                    </time>
                  </div>
                  <p className="text-xs text-muted-foreground">
                    Step {event.ordinal}
                    {event.actorId ? ` · ${event.actorId}` : ""}
                  </p>
                  {event.payload.conflictFeedback &&
                  typeof event.payload.conflictFeedback === "object" &&
                  (event.type === "conflict.feedback" || event.type === "conflict.resolved") ? (
                    <ConflictFeedbackDetails
                      audit={event.payload.conflictFeedback as unknown as ConflictFeedbackRecord}
                    />
                  ) : typeof event.payload.rationale === "string" ? (
                    <p className="whitespace-pre-wrap break-words">{event.payload.rationale}</p>
                  ) : null}
                  {event.type === "git.worktree.prepared" &&
                  typeof event.payload.branch === "string" &&
                  typeof event.payload.baseCommit === "string" ? (
                    <dl className="grid gap-1 text-xs">
                      <div className="grid gap-0.5">
                        <dt className="text-muted-foreground">Branch</dt>
                        <dd className="break-all font-mono">{event.payload.branch}</dd>
                      </div>
                      <div className="grid gap-0.5">
                        <dt className="text-muted-foreground">Base commit</dt>
                        <dd className="break-all font-mono">{event.payload.baseCommit}</dd>
                      </div>
                    </dl>
                  ) : null}
                  {(event.type === "git.commit.prepared" || event.type === "git.commit.approved") &&
                  typeof event.payload.commit === "string" &&
                  typeof event.payload.diffHash === "string" ? (
                    <dl className="grid gap-1 text-xs">
                      <div>
                        <dt className="text-muted-foreground">Commit</dt>
                        <dd className="break-all font-mono">{event.payload.commit}</dd>
                      </div>
                      <div>
                        <dt className="text-muted-foreground">Diff hash</dt>
                        <dd className="break-all font-mono">{event.payload.diffHash}</dd>
                      </div>
                    </dl>
                  ) : null}
                  {typeof event.payload.reason === "string" ? (
                    <p className="break-words">
                      {event.payload.reason === "repository_head_changed"
                        ? "The repository commit changed since observation. Refresh the Git observation and review the updated context."
                        : event.payload.reason === "repository_head_unavailable"
                          ? "The runner could not verify a clean worktree at the observed repository commit."
                          : event.payload.reason.replaceAll("_", " ")}
                    </p>
                  ) : null}

                  {typeof event.payload.verificationEvidence === "string" ? (
                    <Button
                      variant="outline"
                      size="sm"
                      className="justify-self-start"
                      onClick={() => readEvidence(String(event.payload.verificationEvidence))}
                    >
                      Inspect verification evidence
                    </Button>
                  ) : null}
                  {event.payload.localDelivery && typeof event.payload.localDelivery === "object" ? (
                    <LocalDeliveryDetails
                      record={event.payload.localDelivery as unknown as LocalDeliveryRecord}
                      readEvidence={readEvidence}
                      readSource={readSource}
                    />
                  ) : null}
                </li>
              ))}
            </ol>
            {events.length >= 100 ? (
              <Button variant="outline" size="sm" className="justify-self-start" onClick={moreEvents}>
                Load later events
              </Button>
            ) : null}
          </section>
        </>
      ) : null}
    </section>
  );
}
