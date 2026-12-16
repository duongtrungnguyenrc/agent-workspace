import { useEffect, useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import type {
  ChangeFilter,
  HistoricalContext,
  ReviewClient,
  SddRef,
  SourceChange,
  SourceChangePage,
  SourceView,
} from "@/lib/sdd-review";
import { Pin } from "./SddRunReview";

type Props = { client: ReviewClient; onRun: (id: string) => void };

export function SddSourceChanges({
  client,
  onRun,
  initialFilter,
  onQueueChange,
}: Props & { initialFilter: ChangeFilter; onQueueChange: () => void }) {
  const [page, setPage] = useState<SourceChangePage>();
  const [offset, setOffset] = useState(0);
  const [filter, setFilter] = useState(initialFilter);
  const [message, setMessage] = useState("");
  const [revision, setRevision] = useState(0);
  const [error, setError] = useState("");
  useEffect(() => {
    const controller = new AbortController();
    setError("");
    setPage(undefined);
    client
      .changes(controller.signal, offset, filter)
      .then((result) => {
        if (!controller.signal.aborted) setPage(result);
      })
      .catch((error: Error) => {
        if (!controller.signal.aborted) setError(error.message);
      });
    return () => controller.abort();
  }, [client, offset, filter, revision]);

  function refresh() {
    setRevision((current) => current + 1);
    onQueueChange();
  }

  function reviewed(change: SourceChange) {
    setMessage(
      change.resolution?.decision === "dismissed"
        ? "Change dismissed."
        : "Review saved.",
    );
    onQueueChange();
    if (filter === "reviewable" || filter === "open") {
      setOffset(0);
      setRevision((current) => current + 1);
      return;
    }
    setPage(
      (current) =>
        current && {
          ...current,
          changes: current.changes.map((entry) =>
            entry.id === change.id ? change : entry,
          ),
        },
    );
  }

  return (
    <section className="grid min-w-0 gap-3" aria-label="Change Tickets">
      <header className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="font-semibold">Change Tickets</h2>
        <Button size="sm" variant="outline" onClick={refresh}>
          Refresh changes
        </Button>
      </header>
      <label className="flex flex-wrap items-center gap-2 text-sm">
        Show
        <select
          className="rounded-md border bg-background px-2 py-1.5"
          value={filter}
          onChange={(event) => {
            setFilter(event.currentTarget.value as ChangeFilter);
            setMessage("");
            setOffset(0);
          }}
        >
          <option value="reviewable">Needs my review</option>
          <option value="open">All open changes</option>
          <option value="resolved">Resolved and dismissed</option>
          <option value="all">All changes</option>
        </select>
      </label>
      {message ? (
        <p role="status" className="text-sm">
          {message}
        </p>
      ) : null}
      {error ? (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      ) : null}
      {!page && !error ? (
        <p role="status" className="text-sm text-muted-foreground">
          Loading changes…
        </p>
      ) : null}
      {page && !page.changes.length ? (
        <p className="text-sm text-muted-foreground">
          {filter === "reviewable"
            ? "No changes are waiting for your review."
            : "No visible changes on this page."}
        </p>
      ) : null}
      {page?.changes.map((change) => (
        <ChangeCard
          key={change.id}
          change={change}
          client={client}
          onRun={onRun}
          onReviewed={reviewed}
        />
      ))}
      {offset || page?.hasMore ? (
        <nav aria-label="Change Ticket pages" className="flex gap-2">
          <Button
            size="sm"
            variant="outline"
            disabled={!offset}
            onClick={() => setOffset(offset - 50)}
          >
            Previous
          </Button>
          <Button
            size="sm"
            variant="outline"
            disabled={!page?.hasMore}
            onClick={() => setOffset(offset + 50)}
          >
            Next
          </Button>
        </nav>
      ) : null}
    </section>
  );
}

function ChangeCard({
  change,
  client,
  onRun,
  onReviewed,
}: Props & {
  change: SourceChange;
  onReviewed: (change: SourceChange) => void;
}) {
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [snapshots, setSnapshots] = useState<[SourceView, SourceView]>();
  const decisionChange =
    "kind" in change && change.kind === "decision" ? change : undefined;
  const linkChange =
    "kind" in change && change.kind === "decision_link" ? change : undefined;
  async function openSources() {
    if ("kind" in change) return;
    setBusy(true);
    setError("");
    try {
      setSnapshots(
        await Promise.all([
          client.source(change.before),
          client.source(change.after),
        ]),
      );
    } catch (error) {
      setError((error as Error).message);
    } finally {
      setBusy(false);
    }
  }
  async function review(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(
      event.currentTarget,
      (event.nativeEvent as SubmitEvent).submitter,
    );
    const decision =
      form.get("decision") === "dismissed" ? "dismissed" : "reviewed";
    setBusy(true);
    setError("");
    try {
      const result = await client.reviewChange(change.id, {
        after: change.after,
        decision,
        rationale: String(form.get("rationale")).trim(),
      });
      onReviewed(result);
    } catch (error) {
      setError((error as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <article className="grid min-w-0 gap-3 rounded-lg border bg-card p-4 text-sm">
      <header className="grid gap-1">
        <h3 className="font-semibold">
          {linkChange
            ? linkChange.before
              ? `Decision link revision ${linkChange.before.revision} → ${linkChange.after.revision}`
              : "Decision link added"
            : `${decisionChange ? "Decision" : "Source"} revision ${change.before?.revision} → ${change.after.revision}`}
        </h3>
        <p className="text-muted-foreground">
          {change.resolution
            ? change.resolution.decision === "reviewed"
              ? "Reviewed"
              : "Dismissed"
            : "Needs review"}{" "}
          · {new Date(change.detectedAt).toLocaleString()}
        </p>
        {change.reviewer ? (
          <p className="break-all text-muted-foreground">
            Assigned to {change.reviewer}
          </p>
        ) : null}
      </header>
      {linkChange ? (
        <dl className="grid min-w-0 gap-2">
          <div>
            <dt>Linked from</dt>
            <dd>
              <Pin value={linkChange.subject} />
            </dd>
          </div>
          <div>
            <dt>Decision</dt>
            <dd>
              <Pin value={linkChange.decision} />
            </dd>
          </div>
          {linkChange.before ? (
            <div>
              <dt>Previous link</dt>
              <dd>
                <Pin value={linkChange.before} />
              </dd>
            </div>
          ) : null}
          <div>
            <dt className="capitalize">{linkChange.lifecycle} link</dt>
            <dd>
              <Pin value={linkChange.after} />
            </dd>
          </div>
        </dl>
      ) : (
        <div className="grid min-w-0 gap-3 sm:grid-cols-2">
          <div>
            <h4 className="font-medium">
              {decisionChange ? "Previous decision" : "Previous source"}
            </h4>
            {change.before ? <Pin value={change.before} /> : null}
            {decisionChange ? (
              <p className="mt-2 whitespace-pre-wrap break-words">
                {decisionChange.previousDecision}
              </p>
            ) : null}
          </div>
          <div>
            <h4 className="font-medium">
              {decisionChange ? "Replacement decision" : "Replacement source"}
            </h4>
            <Pin value={change.after} />
            {decisionChange ? (
              <p className="mt-2 whitespace-pre-wrap break-words">
                {decisionChange.replacementDecision}
              </p>
            ) : null}
          </div>
        </div>
      )}
      {decisionChange || linkChange ? null : snapshots ? (
        <div className="grid min-w-0 gap-3 sm:grid-cols-2">
          {snapshots.map(({ snapshot, text, freshness }, index) => (
            <section
              key={snapshot.ref.revision}
              className="min-w-0 rounded-md border p-3"
              aria-label={index ? "Replacement snapshot" : "Previous snapshot"}
            >
              <h4 className="break-words font-medium">
                {snapshot.title ?? snapshot.locator}
              </h4>
              <p className="text-xs text-muted-foreground">{freshness}</p>
              <pre className="mt-2 max-h-60 overflow-auto whitespace-pre-wrap break-words text-xs">
                {text}
              </pre>
            </section>
          ))}
        </div>
      ) : (
        <Button
          size="sm"
          variant="outline"
          disabled={busy}
          className="justify-self-start"
          onClick={openSources}
        >
          Compare snapshots
        </Button>
      )}
      {change.impacts.length ? (
        <details>
          <summary className="cursor-pointer font-medium">
            Affected references
          </summary>
          <ul className="mt-2 grid gap-2">
            {change.impacts.map((impact) => (
              <li
                key={impact.kind === "entity" ? impact.ref.id : impact.runId}
                className="grid min-w-0 gap-1 rounded-md border p-2"
              >
                {impact.kind === "entity" ? (
                  <>
                    <p className="capitalize">
                      {impact.entityKind.replaceAll("_", " ")}
                    </p>
                    <Pin value={impact.ref} />
                  </>
                ) : (
                  <>
                    <p>Context Bundle</p>
                    <Pin value={impact.context} />
                    {impact.relationshipPath.length ? (
                      <details>
                        <summary className="cursor-pointer">
                          Relationship path
                        </summary>
                        {impact.relationshipPath.map((ref) => (
                          <Pin key={ref.id} value={ref} />
                        ))}
                      </details>
                    ) : null}
                    <Button
                      size="sm"
                      variant="outline"
                      className="justify-self-start"
                      onClick={() => onRun(impact.runId)}
                    >
                      Open affected run
                    </Button>
                    <ArchivedContext
                      client={client}
                      runId={impact.runId}
                      reference={impact.context}
                    />
                  </>
                )}
                {"pinnedSource" in impact ? (
                  <p className="text-xs text-muted-foreground">
                    Cited source revision {impact.pinnedSource.revision}
                  </p>
                ) : null}
              </li>
            ))}
          </ul>
        </details>
      ) : null}
      {change.impactsTruncated ? (
        <p className="text-muted-foreground">
          Additional impacts exceed the report limit.
        </p>
      ) : null}
      {change.resolution ? (
        <div className="grid gap-1 border-t pt-2">
          <p className="break-all text-muted-foreground">
            {change.resolution.reviewer} ·{" "}
            {new Date(change.resolution.reviewedAt).toLocaleString()}
          </p>
          <p className="whitespace-pre-wrap break-words">
            {change.resolution.rationale}
          </p>
        </div>
      ) : change.canReview ? (
        <form onSubmit={review} className="grid gap-2 border-t pt-3">
          <label className="grid gap-1 font-medium">
            Review rationale
            <textarea
              name="rationale"
              required
              maxLength={4000}
              rows={2}
              className="rounded-md border bg-background p-2 font-normal"
            />
          </label>
          <div className="flex flex-wrap gap-2">
            <Button
              size="sm"
              type="submit"
              name="decision"
              value="reviewed"
              disabled={busy}
            >
              Mark reviewed
            </Button>
            <Button
              size="sm"
              type="submit"
              name="decision"
              value="dismissed"
              variant="outline"
              disabled={busy}
            >
              Dismiss change
            </Button>
          </div>
        </form>
      ) : null}
      {error ? (
        <p role="alert" className="text-destructive">
          {error}
        </p>
      ) : null}
    </article>
  );
}

const unavailableReanalysis = {
  legacy_context: "Graph inputs were not archived for this run.",
  capture_limit: "The discovery graph exceeded the archive limits.",
  unsupported_format: "This version cannot read the discovery archive.",
  archive_integrity:
    "The discovery archive is missing or failed its integrity check.",
  reanalysis_failed: "Discovery could not run against the archived inputs.",
};

function ArchivedContext({
  client,
  runId,
  reference,
}: {
  client: ReviewClient;
  runId: string;
  reference: SddRef;
}) {
  const [replay, setReplay] = useState<HistoricalContext>();
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  async function inspect() {
    setLoading(true);
    setError("");
    try {
      setReplay(await client.replayContext(runId, reference));
    } catch (error) {
      setError((error as Error).message);
    } finally {
      setLoading(false);
    }
  }
  return replay ? (
    <section
      className="grid gap-2 rounded-md border p-3"
      aria-label="Archived context"
    >
      <p className="font-medium">
        Captured {new Date(replay.capturedAt).toLocaleString()}
      </p>
      <p
        className={
          replay.reanalysis.status === "mismatch"
            ? "text-destructive"
            : "text-muted-foreground"
        }
      >
        {replay.reanalysis.status === "matched"
          ? "Reanalysis reproduced the captured context."
          : replay.reanalysis.status === "mismatch"
            ? "Reanalysis produced different context."
            : unavailableReanalysis[replay.reanalysis.reason]}
      </p>
      <dl className="grid gap-2">
        {(
          [
            ["Configuration", replay.context.configuration],
            ["Workflow", replay.workflow],
            ["Policy", replay.policy],
          ] as const
        ).map(([label, ref]) =>
          ref ? (
            <div key={label}>
              <dt>{label}</dt>
              <dd>
                <Pin value={ref} />
              </dd>
            </div>
          ) : null,
        )}
      </dl>
      {replay.sources.length ? (
        <details>
          <summary className="cursor-pointer">
            Captured sources ({replay.sources.length})
            {replay.staleSources.length
              ? ` · ${replay.staleSources.length} superseded`
              : ""}
          </summary>
          <ul className="mt-2 grid gap-1">
            {replay.sources.map((source) => (
              <li key={`${source.id}:${source.revision}`}>
                <Pin value={source} />
                {replay.staleSources.some(
                  (stale) =>
                    stale.id === source.id &&
                    stale.revision === source.revision,
                ) ? (
                  <p className="text-xs text-muted-foreground">Superseded</p>
                ) : null}
              </li>
            ))}
          </ul>
        </details>
      ) : null}
      <p className="text-muted-foreground">Inputs outside the archive</p>
      <ul className="list-disc space-y-1 pl-4 text-muted-foreground">
        {replay.uncapturedInputs.map((input) => (
          <li key={input}>{input}</li>
        ))}
      </ul>
    </section>
  ) : (
    <>
      <Button
        size="sm"
        variant="outline"
        className="justify-self-start"
        disabled={loading}
        onClick={inspect}
      >
        {loading ? "Loading archived context…" : "Inspect archived context"}
      </Button>
      {error ? (
        <p role="alert" className="text-destructive">
          {error}
        </p>
      ) : null}
    </>
  );
}
