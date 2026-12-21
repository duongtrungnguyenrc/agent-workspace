import { lazy, Suspense, useCallback, useMemo, useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import { DetailSkeleton } from "@/components/DetailSkeleton";
import { BoardViews, Filters, type BoardView } from "@/components/Filters";
import { KanbanBoard } from "@/components/KanbanBoard";
import { Summary } from "@/components/Summary";
import { useWorkspaceActions, useWorkspaceState } from "@/context/WorkspaceContext";
import { buildTicketSearchIndex, filterTickets } from "@/lib/ticket-filter";
import type { GroupBy, ReviewFilter, TicketKind, TicketStatus, TicketType } from "@/types/kanban";

const HierarchyPage = lazy(() =>
  import("@/components/HierarchyPage").then(({ HierarchyPage }) => ({ default: HierarchyPage })),
);
const MindMapPage = lazy(() =>
  import("@/components/MindMapPage").then(({ MindMapPage }) => ({ default: MindMapPage })),
);

export function BoardRoute() {
  const navigate = useNavigate();
  const { collection } = useWorkspaceState();
  const { moveTicket, runAction } = useWorkspaceActions();

  const [boardView, setBoardView] = useState<BoardView>("kanban");
  const [query, setQuery] = useState("");
  const [typesSelected, setTypesSelected] = useState<TicketType[]>([]);
  const [kindsSelected, setKindsSelected] = useState<TicketKind[]>([]);
  const [statusesSelected, setStatusesSelected] = useState<TicketStatus[]>([]);
  const [reviewsSelected, setReviewsSelected] = useState<ReviewFilter[]>([]);
  const [groupBy, setGroupBy] = useState<GroupBy>("status");

  const searchIndex = useMemo(() => buildTicketSearchIndex(collection.tickets), [collection.tickets]);

  const filteredTickets = useMemo(
    () =>
      filterTickets(collection.tickets, searchIndex, {
        query,
        types: typesSelected,
        kinds: kindsSelected,
        statuses: statusesSelected,
        reviews: reviewsSelected,
      }),
    [collection.tickets, kindsSelected, query, reviewsSelected, searchIndex, statusesSelected, typesSelected],
  );

  const resetFilters = useCallback(() => {
    setQuery("");
    setTypesSelected([]);
    setKindsSelected([]);
    setStatusesSelected([]);
    setReviewsSelected([]);
  }, []);

  const openTicket = useCallback(
    (id: number) => {
      void navigate({ to: "/tickets/$ticketId", params: { ticketId: String(id) } });
    },
    [navigate],
  );

  return (
    <BoardViews view={boardView} onView={setBoardView}>
      <Summary tickets={filteredTickets} statuses={collection.statuses} />
      <Filters
        query={query}
        typesSelected={typesSelected}
        kindsSelected={kindsSelected}
        statusesSelected={statusesSelected}
        reviewsSelected={reviewsSelected}
        groupBy={groupBy}
        types={collection.types}
        kinds={collection.kinds}
        statuses={collection.statuses}
        view={boardView}
        shown={filteredTickets.length}
        total={collection.tickets.length}
        onQuery={setQuery}
        onTypes={setTypesSelected}
        onKinds={setKindsSelected}
        onStatuses={setStatusesSelected}
        onReviews={setReviewsSelected}
        onGroupBy={setGroupBy}
        onReset={resetFilters}
      />
      {boardView === "kanban" ? (
        <KanbanBoard
          tickets={filteredTickets}
          allTickets={collection.tickets}
          statuses={collection.statuses}
          types={collection.types}
          kinds={collection.kinds}
          groupBy={groupBy}
          onOpen={openTicket}
          onMove={moveTicket}
          onAction={runAction}
        />
      ) : boardView === "list" ? (
        <Suspense fallback={<DetailSkeleton />}>
          <HierarchyPage tickets={filteredTickets} allTickets={collection.tickets} onOpen={openTicket} />
        </Suspense>
      ) : (
        <Suspense fallback={<DetailSkeleton />}>
          <MindMapPage tickets={filteredTickets} onOpen={openTicket} />
        </Suspense>
      )}
    </BoardViews>
  );
}
