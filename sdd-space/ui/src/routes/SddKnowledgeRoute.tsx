import { SddKnowledgeExplorer } from "@/components/SddKnowledgeExplorer";
import { useWorkspaceState } from "@/context/WorkspaceContext";
import { reviewClient } from "@/lib/sdd-review";

// Module-level singleton avoids re-instantiating the client on re-renders.
const knowledgeClient = reviewClient();

export function SddKnowledgeRoute() {
  const { collection } = useWorkspaceState();

  return (
    <section className="grid w-full min-w-0 gap-5">
      <h1 className="text-xl font-semibold">Knowledge Graph</h1>
      <SddKnowledgeExplorer client={knowledgeClient} tickets={collection.tickets} />
    </section>
  );
}
