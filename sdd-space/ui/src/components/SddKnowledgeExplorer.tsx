// @ts-nocheck
import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { SearchIcon, XIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import type { KnowledgeOverview, KnowledgeQuery, KnowledgeResults, ReviewClient, SddRef } from "@/lib/sdd-review";
import { Pin } from "./SddRunReview";
import type { TicketListItem } from "@/types/kanban";
import { KnowledgeGraphExplorer } from "./KnowledgeGraphExplorer";
import {
  graphKey,
  matchedNodeIds,
  matchingTicketKeys,
  narrowGraph,
  overviewGraph,
  type KnowledgeNode,
} from "./knowledge-graph-model";

type Match = KnowledgeResults["matches"][number];
type Citation = { snapshot: SddRef; locator: string };
function ReferenceList({ label, refs }: { label: string; refs: readonly SddRef[] }) {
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
          <li key={`${snapshot.id}:${index}`} className="grid gap-1 rounded border p-2">
            <span className="break-all text-muted-foreground">{locator}</span>
            <Pin value={snapshot} />
          </li>
        ))}
      </ul>
    </details>
  );
}

function MatchCard({ match, onGraph }: { match: Match; onGraph: (node: KnowledgeNode) => void }) {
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
      ? [record.claim.truthDomain, record.claim.epistemicStatus, record.claim.lifecycle, record.claim.freshness]
      : record.type === "entity"
        ? [record.entity.kind]
        : record.type === "source"
          ? [record.source.origin, "current"]
          : [record.evidence.relation, record.evidence.freshness];
  return (
    <Card role="article" className="grid min-w-0 gap-2 p-4 text-sm">
      <p className="break-words text-xs capitalize text-muted-foreground">
        {[record.type, ...labels].join(" · ").replaceAll("_", " ")}
      </p>
      <h3 className="break-words font-semibold">{title}</h3>
      <p className="text-xs text-muted-foreground">Match by {match.rank.replaceAll("_", " ")}</p>
      <Pin value={subject.ref} />
      {match.related ? (
        <>
          <p className="text-xs capitalize text-muted-foreground">
            {match.related.predicate.replaceAll("_", " ")} · {match.related.trust}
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
          <Button size="sm" variant="outline" className="justify-self-start" onClick={() => onGraph(record.entity)}>
            Focus in graph
          </Button>
        </>
      ) : null}
      {record.type === "claim" ? (
        <>
          <Citations citations={record.claim.provenance} />
          <ReferenceList label="Subject" refs={[record.claim.subject]} />
          {record.claim.scope.length ? <p className="break-words">Scope {record.claim.scope.join(", ")}</p> : null}
          {record.claim.validFrom || record.claim.validUntil ? (
            <p className="text-xs text-muted-foreground">
              Validity {record.claim.validFrom ?? "Open start"} to {record.claim.validUntil ?? "Open end"}
            </p>
          ) : null}
          {record.evidence.length ? (
            <details>
              <summary className="cursor-pointer font-medium">Linked evidence</summary>
              <ul className="mt-2 grid gap-2">
                {record.evidence.map((evidence) => (
                  <li key={evidence.ref.id} className="grid gap-1 rounded border p-2">
                    <p className="capitalize">
                      {evidence.relation} · {evidence.freshness}
                    </p>
                    <Pin value={evidence.ref} />
                    <Citations citations={[evidence.provenance]} />
                  </li>
                ))}
              </ul>
              {record.evidenceTruncated ? (
                <p className="mt-2 text-muted-foreground">Additional evidence is available in the project.</p>
              ) : null}
            </details>
          ) : null}
        </>
      ) : null}
      {record.type === "source" ? (
        <p className="break-all text-muted-foreground">
          {record.source.locator} · {new Date(record.source.fetchedAt).toLocaleString()}
        </p>
      ) : null}
      {record.type === "evidence" ? (
        <>
          <ReferenceList label="Claim" refs={[record.evidence.claim]} />
          <Citations citations={[record.evidence.provenance]} />
        </>
      ) : null}
    </Card>
  );
}

export function SddKnowledgeExplorer({
  client,
  tickets,
}: {
  client: ReviewClient;
  tickets: readonly TicketListItem[];
}) {
  const [overview, setOverview] = useState<KnowledgeOverview>();
  const [overviewError, setOverviewError] = useState("");
  const [revision, setRevision] = useState(0);
  const [search, setSearch] = useState<KnowledgeResults["matches"]>();
  const [ticketQuery, setTicketQuery] = useState<string>();
  const [resultLimit, setResultLimit] = useState(20);
  const [queryText, setQueryText] = useState("");
  const [recordType, setRecordType] = useState<NonNullable<KnowledgeQuery["recordType"]> | "all">("all");
  const [truthDomain, setTruthDomain] = useState<NonNullable<KnowledgeQuery["truthDomain"]> | "all">("all");
  const [includeNeighbors, setIncludeNeighbors] = useState(false);
  const [focusRequest, setFocusRequest] = useState<{ key: string }>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const active = useRef<AbortController>(null);

  useEffect(() => {
    const controller = new AbortController();
    setOverviewError("");
    client
      .knowledgeOverview(controller.signal)
      .then((result) => {
        if (!controller.signal.aborted) setOverview(result);
      })
      .catch((reason: unknown) => {
        if (!controller.signal.aborted) setOverviewError(reason instanceof Error ? reason.message : String(reason));
      });
    return () => controller.abort();
  }, [client, revision]);

  useEffect(() => () => active.current?.abort(), [client]);
  const full = useMemo(() => overview && overviewGraph(overview, tickets), [overview, tickets]);
  const graph = useMemo(() => {
    if (!full || !search) return full;
    const matches = matchedNodeIds(full, search);
    if (ticketQuery !== undefined) {
      for (const key of matchingTicketKeys(tickets, ticketQuery)) matches.add(key);
    }
    return narrowGraph(full, matches, includeNeighbors);
  }, [full, search, ticketQuery, tickets, includeNeighbors]);

  function reset() {
    active.current?.abort();
    setQueryText("");
    setRecordType("all");
    setTruthDomain("all");
    setIncludeNeighbors(false);
    setSearch(undefined);
    setTicketQuery(undefined);
    setFocusRequest(undefined);
    setBusy(false);
    setError("");
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const text = queryText.trim();
    if (!text) {
      reset();
      return;
    }
    active.current?.abort();
    const controller = new AbortController();
    active.current = controller;
    setBusy(true);
    setError("");
    try {
      const matches: KnowledgeResults["matches"] = [];
      let offset: number | null = 0;
      do {
        const page = await client.retrieve(
          {
            query: text,
            limit: 100,
            offset,
            ...(recordType !== "all" && { recordType }),
            ...(truthDomain !== "all" && { truthDomain }),
          },
          controller.signal,
        );
        if (controller.signal.aborted) return;
        matches.push(...page.matches);
        offset = page.nextOffset;
      } while (offset !== null);
      setSearch(matches);
      setTicketQuery(recordType === "all" && truthDomain === "all" ? text : undefined);
      setResultLimit(20);
      setFocusRequest(undefined);
    } catch (reason) {
      if (!controller.signal.aborted) setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  return (
    <section className="grid min-w-0 gap-4" aria-label="Knowledge explorer">
      <Card className="gap-3 p-4">
        <form
          onSubmit={submit}
          className="grid min-w-0 gap-3 sm:grid-cols-2 lg:grid-cols-[minmax(0,1fr)_minmax(8rem,auto)_minmax(10rem,auto)_auto] lg:items-end"
        >
          <div className="grid gap-2">
            <Label htmlFor="sdd-knowledge-query">Search knowledge and tickets</Label>
            <Input
              id="sdd-knowledge-query"
              value={queryText}
              name="query"
              maxLength={240}
              placeholder="Narrow the project graph…"
              onChange={(event) => setQueryText(event.target.value)}
            />
          </div>
          <div className="grid gap-2">
            <Label htmlFor="sdd-knowledge-type">Record type</Label>
            <Select value={recordType} onValueChange={(value) => setRecordType(value as typeof recordType)}>
              <SelectTrigger id="sdd-knowledge-type" className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All records</SelectItem>
                <SelectItem value="entity">Entity</SelectItem>
                <SelectItem value="claim">Claim</SelectItem>
                <SelectItem value="evidence">Evidence</SelectItem>
                <SelectItem value="source">Source</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div className="grid gap-2">
            <Label htmlFor="sdd-knowledge-domain">Truth domain</Label>
            <Select value={truthDomain} onValueChange={(value) => setTruthDomain(value as typeof truthDomain)}>
              <SelectTrigger id="sdd-knowledge-domain" className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All domains</SelectItem>
                <SelectItem value="intent">Intent</SelectItem>
                <SelectItem value="implementation">Implementation</SelectItem>
                <SelectItem value="verification">Verification</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div className="flex flex-wrap gap-2">
            <Button type="submit">
              <SearchIcon /> Search
            </Button>
            {search || queryText ? (
              <Button type="button" variant="outline" onClick={reset} aria-label="Clear search">
                <XIcon /> Clear
              </Button>
            ) : null}
          </div>
          <div className="flex min-w-0 items-center gap-2 sm:col-span-full">
            <Switch id="sdd-knowledge-relationships" checked={includeNeighbors} onCheckedChange={setIncludeNeighbors} />
            <Label htmlFor="sdd-knowledge-relationships" className="min-w-0 font-normal">
              Include connected nodes in search
            </Label>
          </div>
        </form>
      </Card>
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
      {overviewError ? (
        <Card className="items-start gap-2 p-4">
          <p role="alert" className="text-sm text-destructive">
            {overviewError}
          </p>
          <Button variant="outline" onClick={() => setRevision((value) => value + 1)}>
            Retry graph
          </Button>
        </Card>
      ) : !graph ? (
        <p role="status" className="text-sm text-muted-foreground">
          Loading project graph…
        </p>
      ) : (
        <KnowledgeGraphExplorer
          initial={graph}
          full={full ?? graph}
          client={client}
          tickets={tickets}
          focusRequest={focusRequest}
          filtered={search !== undefined}
        />
      )}
      {search?.length ? (
        <section aria-label="Knowledge search results" className="grid min-w-0 gap-3">
          {search.slice(0, resultLimit).map((match, index) => (
            <MatchCard key={index} match={match} onGraph={(node) => setFocusRequest({ key: graphKey(node.ref) })} />
          ))}
          {resultLimit < search.length ? (
            <Button
              variant="outline"
              className="justify-self-start"
              onClick={() => setResultLimit((limit) => limit + 20)}
            >
              More results
            </Button>
          ) : null}
        </section>
      ) : search && !graph?.nodes.size ? (
        <p className="text-sm text-muted-foreground">No visible records match this search.</p>
      ) : null}
    </section>
  );
}
