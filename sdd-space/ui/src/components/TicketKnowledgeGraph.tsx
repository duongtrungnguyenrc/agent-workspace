import { useState } from "react";
import { Link } from "@tanstack/react-router";
import type { TicketListItem } from "@/types/kanban";
import type { collectFeatureKnowledge } from "../../../tickets/application/context/feature-knowledge";
import { formatType } from "@/lib/format";
import KnowledgeGraphViewport from "./KnowledgeGraphViewport";
import { overviewGraph, type KnowledgeGraph } from "./knowledge-graph-model";

type Graph = ReturnType<typeof collectFeatureKnowledge>;

export function TicketKnowledgeGraph({ tickets }: { tickets: TicketListItem[] }) {
  const [graph, setGraph] = useState<Graph | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [visual, setVisual] = useState<KnowledgeGraph | null>(null);
  const features = tickets.filter((ticket) => ticket.type === "feature");
  const labels = new Map(tickets.map((ticket) => [ticket.id, ticket.title]));

  async function load(id: string) {
    setGraph(null);
    setError("");
    if (!id) return;
    setLoading(true);
    try {
      const response = await fetch(`/api/tickets/${id}/graph`);
      if (!response.ok) throw new Error(`Knowledge retrieval failed (HTTP ${response.status})`);
      const result = (await response.json()) as Graph;
      setGraph(result);
      const refs = result.revisions.map((revision) => ({
        ref: {
          id: "ticket-" + revision.ticket_id + "-r" + revision.revision,
          revision: revision.revision,
          contentHash: String(revision.revision_id),
        },
        name: "SDD-" + revision.ticket_id + " r" + revision.revision,
        kind: String(revision.snapshot.type),
        description: String(revision.snapshot.title || ""),
        sources: [],
      }));
      const byId = new Map(
        result.revisions.map((revision) => [
          revision.revision_id,
          {
            id: "ticket-" + revision.ticket_id + "-r" + revision.revision,
            revision: revision.revision,
            contentHash: String(revision.revision_id),
          },
        ]),
      );
      const relationships = result.links
        .map((link) => ({
          subject: byId.get(link.from.revision_id),
          object: byId.get(link.to.revision_id),
          predicate: link.link_type,
          epistemicStatus: "recorded",
          provenance: [],
        }))
        .filter((link) => link.subject && link.object);
      setVisual(overviewGraph({ nodes: refs, relationships }, tickets));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setLoading(false);
    }
  }

  return (
    <section className="grid gap-5">
      <h1 className="text-xl font-semibold">Ticket knowledge</h1>
      <label className="grid max-w-xl gap-1 text-sm">
        Feature
        <select
          className="rounded border bg-background p-2"
          disabled={loading}
          onChange={(event) => void load(event.target.value)}
        >
          <option value="">Select a feature</option>
          {features.map((ticket) => (
            <option key={ticket.id} value={ticket.id}>
              SDD-{ticket.id} · {ticket.title}
            </option>
          ))}
        </select>
      </label>
      {loading && <p role="status">Retrieving ticket revisions…</p>}
      {error && <p role="alert">{error}</p>}
      {visual && (
        <section className="min-h-[620px] overflow-hidden rounded-lg border bg-slate-950">
          <KnowledgeGraphViewport
            graph={visual}
            fitScope={visual}
            onNode={() => {}}
            onEdge={() => {}}
            onUnavailable={(reason) => setError(reason)}
          />
        </section>
      )}
      {graph && (
        <div className="grid gap-4 lg:grid-cols-2">
          <section className="rounded-lg border p-4">
            <h2 className="mb-3 font-semibold">Ticket revisions</h2>
            <ul className="grid gap-2 text-sm">
              {graph.revisions.map((revision) => (
                <li key={revision.revision_id}>
                  <Link className="underline" to="/tickets/$ticketId" params={{ ticketId: String(revision.ticket_id) }}>
                    SDD-{revision.ticket_id} r{revision.revision} · {String(revision.snapshot.title)}
                  </Link>
                  <span className="text-muted-foreground">
                    {" "}
                    · {formatType(String(revision.snapshot.type))} · {revision.current ? "Current" : "Historical"}
                  </span>
                </li>
              ))}
            </ul>
          </section>
          <section className="rounded-lg border p-4">
            <h2 className="mb-3 font-semibold">Revision links</h2>
            {graph.unresolved_contradiction_count > 0 && (
              <p role="status">{graph.unresolved_contradiction_count} unresolved contradictions</p>
            )}
            {!graph.links.length && <p className="text-sm text-muted-foreground">No revision links.</p>}
            <ul className="grid gap-2 text-sm">
              {graph.links.map(({ id, from, to, link_type }) => (
                <li key={id}>
                  {labels.get(from.ticket_id) ?? `SDD-${from.ticket_id}`} r{from.revision}
                  {" → "}
                  {link_type.replaceAll("_", " ")}
                  {" → "}
                  {labels.get(to.ticket_id) ?? `SDD-${to.ticket_id}`} r{to.revision}
                </li>
              ))}
            </ul>
          </section>
        </div>
      )}
    </section>
  );
}
