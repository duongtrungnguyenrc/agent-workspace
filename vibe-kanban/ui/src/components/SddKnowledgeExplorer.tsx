import { useEffect, useRef, useState, type FormEvent } from "react";
import { SearchIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import type {
  KnowledgeQuery,
  KnowledgeRelationships,
  KnowledgeResults,
  ReviewClient,
  SddRef,
} from "@/lib/sdd-review";
import { Pin } from "./SddRunReview";

type Match = KnowledgeResults["matches"][number];
type Citation = { snapshot: SddRef; locator: string };
const selectStyle = "h-9 rounded-md border bg-background px-3 text-sm";
const predicates = [
  "derived_from",
  "relates_to",
  "implements",
  "depends_on",
  "constrained_by",
  "supersedes",
  "touches",
  "child_of",
] as const;
const relatedQuery = (start: string) => ({
  start,
  predicates: [...predicates],
  depth: 2,
  limit: 30,
  includeInferred: true,
});

function ReferenceList({
  label,
  refs,
}: {
  label: string;
  refs: readonly SddRef[];
}) {
  if (!refs.length) return null;
  return (
    <details className="min-w-0 text-sm">
      <summary className="cursor-pointer font-medium">{label}</summary>
      <ol className="mt-2 grid list-decimal gap-2 pl-5">
        {refs.map((ref, index) => (
          <li key={`${ref.id}:${index}`}>
            <Pin value={ref} />
          </li>
        ))}
      </ol>
    </details>
  );
}

function Citations({ citations }: { citations: readonly Citation[] }) {
  if (!citations.length) return null;
  return (
    <details className="text-sm">
      <summary className="cursor-pointer font-medium">Source citations</summary>
      <ul className="mt-2 grid gap-2">
        {citations.map(({ snapshot, locator }, index) => (
          <li
            key={`${snapshot.id}:${index}`}
            className="grid gap-1 rounded border p-2"
          >
            <span className="break-all text-muted-foreground">{locator}</span>
            <Pin value={snapshot} />
          </li>
        ))}
      </ul>
    </details>
  );
}

function MatchCard({
  match,
  onGraph,
}: {
  match: Match;
  onGraph: (id: string, title: string) => void;
}) {
  const { record } = match;
  const subject =
    record.type === "entity"
      ? record.entity
      : record.type === "claim"
        ? record.claim
        : record.type === "source"
          ? record.source
          : record.evidence;
  const title =
    record.type === "entity"
      ? record.entity.name
      : record.type === "source"
        ? (record.source.title ?? record.source.ref.id)
        : record.type === "claim"
          ? record.claim.statement
          : record.evidence.ref.id;
  const labels =
    record.type === "claim"
      ? [
          record.claim.truthDomain,
          record.claim.epistemicStatus,
          record.claim.lifecycle,
          record.claim.freshness,
        ]
      : record.type === "entity"
        ? [record.entity.kind]
        : record.type === "source"
          ? [record.source.origin, "current"]
          : [record.evidence.relation, record.evidence.freshness];
  return (
    <article className="grid min-w-0 gap-2 rounded-lg border bg-card p-4 text-sm">
      <p className="break-words text-xs capitalize text-muted-foreground">
        {[record.type, ...labels].join(" · ").replaceAll("_", " ")}
      </p>
      <h3 className="break-words font-semibold">{title}</h3>
      <p className="text-xs text-muted-foreground">
        Match by {match.rank.replaceAll("_", " ")}
      </p>
      <Pin value={subject.ref} />
      {match.related ? (
        <>
          <p className="text-xs capitalize text-muted-foreground">
            {match.related.predicate.replaceAll("_", " ")} ·{" "}
            {match.related.trust}
            {match.related.required ? " · Required context" : ""}
          </p>
          <ReferenceList label="Retrieval path" refs={match.related.path} />
        </>
      ) : null}
      {match.snippet && match.snippet !== title ? (
        <p className="whitespace-pre-wrap break-words">{match.snippet}</p>
      ) : null}
      {record.type === "entity" ? (
        <>
          <ReferenceList label="Sources" refs={record.entity.sources ?? []} />
          <Button
            size="sm"
            variant="outline"
            className="justify-self-start"
            onClick={() => onGraph(record.entity.ref.id, title)}
          >
            View relationships
          </Button>
        </>
      ) : null}
      {record.type === "claim" ? (
        <>
          <Citations citations={record.claim.provenance} />
          <ReferenceList label="Subject" refs={[record.claim.subject]} />
          {record.claim.scope.length ? (
            <p className="break-words">Scope {record.claim.scope.join(", ")}</p>
          ) : null}
          {record.claim.validFrom || record.claim.validUntil ? (
            <p className="text-xs text-muted-foreground">
              Validity {record.claim.validFrom ?? "Open start"} to{" "}
              {record.claim.validUntil ?? "Open end"}
            </p>
          ) : null}
          {record.evidence.length ? (
            <details>
              <summary className="cursor-pointer font-medium">
                Linked evidence
              </summary>
              <ul className="mt-2 grid gap-2">
                {record.evidence.map((evidence) => (
                  <li
                    key={evidence.ref.id}
                    className="grid gap-1 rounded border p-2"
                  >
                    <p className="capitalize">
                      {evidence.relation} · {evidence.freshness}
                    </p>
                    <Pin value={evidence.ref} />
                    <Citations citations={[evidence.provenance]} />
                  </li>
                ))}
              </ul>
              {record.evidenceTruncated ? (
                <p className="mt-2 text-muted-foreground">
                  Additional evidence is available in the project.
                </p>
              ) : null}
            </details>
          ) : null}
        </>
      ) : null}
      {record.type === "source" ? (
        <p className="break-all text-muted-foreground">
          {record.source.locator} ·{" "}
          {new Date(record.source.fetchedAt).toLocaleString()}
        </p>
      ) : null}
      {record.type === "evidence" ? (
        <>
          <ReferenceList label="Claim" refs={[record.evidence.claim]} />
          <Citations citations={[record.evidence.provenance]} />
        </>
      ) : null}
    </article>
  );
}

export function SddKnowledgeExplorer({ client }: { client: ReviewClient }) {
  const [search, setSearch] = useState<{
    query: KnowledgeQuery;
    result: KnowledgeResults;
  }>();
  const [graph, setGraph] = useState<{
    start: string;
    title: string;
    result: KnowledgeRelationships;
  }>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const active = useRef<AbortController>(null);
  const graphPanel = useRef<HTMLElement>(null);
  useEffect(() => () => active.current?.abort(), []);
  useEffect(() => {
    if (graph) graphPanel.current?.focus();
  }, [graph]);

  async function load(action: (signal: AbortSignal) => Promise<void>) {
    active.current?.abort();
    const controller = new AbortController();
    active.current = controller;
    setBusy(true);
    setError("");
    try {
      await action(controller.signal);
    } catch (error) {
      if (!controller.signal.aborted) setError((error as Error).message);
    } finally {
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  function retrieve(query: KnowledgeQuery) {
    setGraph(undefined);
    setSearch(undefined);
    void load(async (signal) => {
      const result = await client.retrieve(query, signal);
      if (!signal.aborted) setSearch({ query, result });
    });
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const query = String(form.get("query")).trim();
    if (!query) return;
    const recordType = form.get("recordType") as
      KnowledgeQuery["recordType"] | "";
    const truthDomain = form.get("truthDomain") as
      KnowledgeQuery["truthDomain"] | "";
    retrieve({
      query,
      limit: 20,
      ...(recordType && { recordType }),
      ...(truthDomain && { truthDomain }),
      ...(graph &&
        form.has("includeRelationships") && {
          graph: relatedQuery(graph.start),
        }),
    });
  }

  function relationships(start: string, title: string) {
    setGraph(undefined);
    void load(async (signal) => {
      const result = await client.traverse(relatedQuery(start), signal);
      if (!signal.aborted) setGraph({ start, title, result });
    });
  }

  return (
    <section className="grid min-w-0 gap-4" aria-label="Knowledge explorer">
      <form
        onSubmit={submit}
        className="grid gap-3 rounded-lg border bg-card p-4 sm:grid-cols-[minmax(0,1fr)_auto_auto_auto] sm:items-end"
      >
        <div className="grid gap-2">
          <Label htmlFor="sdd-knowledge-query">Search knowledge</Label>
          <Input
            id="sdd-knowledge-query"
            name="query"
            required
            maxLength={240}
          />
        </div>
        <div className="grid gap-2">
          <Label htmlFor="sdd-knowledge-type">Record type</Label>
          <select
            id="sdd-knowledge-type"
            name="recordType"
            className={selectStyle}
          >
            <option value="">All records</option>
            <option value="entity">Entity</option>
            <option value="claim">Claim</option>
            <option value="evidence">Evidence</option>
            <option value="source">Source</option>
          </select>
        </div>
        <div className="grid gap-2">
          <Label htmlFor="sdd-knowledge-domain">Truth domain</Label>
          <select
            id="sdd-knowledge-domain"
            name="truthDomain"
            className={selectStyle}
          >
            <option value="">All domains</option>
            <option value="intent">Intent</option>
            <option value="implementation">Implementation</option>
            <option value="verification">Verification</option>
          </select>
        </div>
        <Button type="submit">
          <SearchIcon /> Search
        </Button>
        {graph ? (
          <label className="flex items-start gap-2 text-sm sm:col-span-full">
            <input
              className="mt-1"
              type="checkbox"
              name="includeRelationships"
            />
            Include relationships for {graph.title}
          </label>
        ) : null}
      </form>
      {busy ? (
        <p role="status" className="text-sm text-muted-foreground">
          Loading knowledge…
        </p>
      ) : null}
      {error ? (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      ) : null}
      {graph ? (
        <section
          aria-label="Knowledge relationships"
          ref={graphPanel}
          tabIndex={-1}
          className="grid gap-3 rounded-lg border bg-muted/30 p-4"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="break-words font-semibold">
              Relationships for {graph.title}
            </h2>
            <Button
              size="sm"
              variant="ghost"
              onClick={() => setGraph(undefined)}
            >
              Close relationships
            </Button>
          </div>
          {graph.result.matches.length ? (
            <ul className="grid gap-2">
              {graph.result.matches.map(({ relationship, path }) => (
                <li
                  key={relationship.ref.id}
                  className="grid min-w-0 gap-2 rounded border bg-card p-3 text-sm"
                >
                  <p className="break-all font-medium">
                    {relationship.subject.id} ·{" "}
                    {relationship.predicate.replaceAll("_", " ")} ·{" "}
                    {relationship.object.id}
                  </p>
                  <p className="capitalize text-muted-foreground">
                    {[
                      relationship.truthDomain,
                      relationship.epistemicStatus,
                      relationship.lifecycle,
                      relationship.freshness,
                    ].join(" · ")}
                  </p>
                  {relationship.scope.length ? (
                    <p className="break-words">
                      Scope {relationship.scope.join(", ")}
                    </p>
                  ) : null}
                  <Pin value={relationship.ref} />
                  <ReferenceList label="Relationship path" refs={path} />
                  <Citations citations={relationship.provenance} />
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-sm text-muted-foreground">
              No visible relationships.
            </p>
          )}
          {graph.result.truncated ? (
            <p className="text-sm text-muted-foreground">
              Relationship results are limited to two hops and 30 matches.
            </p>
          ) : null}
        </section>
      ) : null}
      {search?.result.matches.length ? (
        <section
          aria-label="Knowledge search results"
          className="grid min-w-0 gap-3"
        >
          {search.result.matches.map((match, index) => (
            <MatchCard key={index} match={match} onGraph={relationships} />
          ))}
          {search.result.nextOffset !== null ? (
            <Button
              variant="outline"
              className="justify-self-start"
              onClick={() =>
                retrieve({ ...search.query, offset: search.result.nextOffset! })
              }
            >
              Next results
            </Button>
          ) : null}
        </section>
      ) : search ? (
        <p className="text-sm text-muted-foreground">
          No visible records match this search.
        </p>
      ) : null}
    </section>
  );
}
