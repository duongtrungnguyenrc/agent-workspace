import { SddKnowledgeExplorer } from "@/components/SddKnowledgeExplorer";
import { useWorkspaceState } from "@/context/WorkspaceContext";

export function SddKnowledgeRoute() {
  const { collection } = useWorkspaceState();
  const feature = collection.tickets.find((ticket) => ticket.type === "feature") ?? collection.tickets[0];
  const client = {
    async knowledgeOverview() {
      if (!feature) return { nodes: [], relationships: [] };
      const response = await fetch(`/api/tickets/${feature.id}/graph`);
      const graph = await response.json();
      const refs = graph.revisions.map((revision: any) => ({
        id: `ticket-${revision.ticket_id}-r${revision.revision}`,
        revision: revision.revision,
        contentHash: String(revision.revision_id),
      }));
      const byId = new Map(graph.revisions.map((revision: any, index: number) => [revision.revision_id, refs[index]]));
      return {
        nodes: graph.revisions.map((revision: any, index: number) => ({
          ref: refs[index],
          name: `SDD-${revision.ticket_id} r${revision.revision}`,
          kind: String(revision.snapshot.type),
          description: [
            revision.snapshot.title,
            revision.snapshot.raw_requirement,
            revision.snapshot.specification,
            revision.snapshot.execution_plan,
            revision.snapshot.source_snapshot,
            revision.snapshot.source_url,
            revision.snapshot.evidence_kind,
          ]
            .filter(Boolean)
            .join("\n"),
          sources: [],
        })),
        relationships: graph.links
          .map((link: any) => ({
            ref: { id: `link-${link.id}`, revision: 1, contentHash: String(link.id) },
            subject: byId.get(link.from.revision_id),
            object: byId.get(link.to.revision_id),
            predicate: link.link_type,
            epistemicStatus: "recorded",
            provenance: [],
          }))
          .filter((link: any) => link.subject && link.object),
      };
    },
    async retrieve(input: any) {
      if (!feature) return { matches: [], nextOffset: null };
      const response = await fetch(
        "/api/tickets/" + feature.id + "/knowledge-search?q=" + encodeURIComponent(String(input.query || "")),
      );
      const result: any = await response.json();
      return {
        nextOffset: null,
        matches: result.results.map((item: any) => ({
          rank: item.matched_fields.join(","),
          record: {
            type: "entity",
            entity: {
              ref: {
                id: "ticket-" + item.ticket_id + "-r" + item.revision,
                revision: item.revision,
                contentHash: String(item.revision_id),
              },
              name: "SDD-" + item.ticket_id + " r" + item.revision,
              kind: String(item.snapshot.type || "ticket"),
              description: Object.values(item.snapshot).filter(Boolean).join("\n"),
              sources: [],
            },
          },
          snippet: Object.values(item.snapshot).filter(Boolean).join(" "),
        })),
      };
    },
  };

  return <SddKnowledgeExplorer client={client} tickets={collection.tickets} />;
}
