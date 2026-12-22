import { useCallback, useEffect, useState } from "react";
import { useNavigate, useParams } from "@tanstack/react-router";
import { DetailSkeleton } from "@/components/DetailSkeleton";
import { TicketDetailPage } from "@/components/TicketDetailPage";
import { useWorkspaceActions, useWorkspaceState } from "@/context/WorkspaceContext";
import { api } from "@/lib/api";
import type { TicketDetail } from "@/types/kanban";

export function TicketDetailRoute() {
  const { ticketId } = useParams({ from: "/tickets/$ticketId" });
  const id = /^\d+$/.test(ticketId) ? Number(ticketId) : NaN;
  const navigate = useNavigate();
  const { collection, ticketRevision } = useWorkspaceState();
  const { deleteTicket, moveTicket, runAction, saveTicket, setError } = useWorkspaceActions();
  const [detail, setDetail] = useState<TicketDetail | null>(null);

  useEffect(() => {
    if (!Number.isSafeInteger(id) || id <= 0) {
      void navigate({ to: "/" });
      return;
    }
    let cancelled = false;
    api
      .ticket(id)
      .then((result) => {
        if (!cancelled) {
          setDetail(result);
          setError(null);
        }
      })
      .catch((err) => {
        if (cancelled) return;
        const message = err instanceof Error ? err.message : "Failed to load ticket";
        if (message.includes("not found")) void navigate({ to: "/" });
        setError(message);
      });
    return () => {
      cancelled = true;
    };
  }, [id, navigate, setError, ticketRevision]);

  const handleBack = useCallback(() => {
    void navigate({ to: "/" });
  }, [navigate]);

  const handleOpen = useCallback(
    (nextId: number) => {
      void navigate({ to: "/tickets/$ticketId", params: { ticketId: String(nextId) } });
    },
    [navigate],
  );

  if (!detail || detail.id !== id) {
    return <DetailSkeleton />;
  }

  return (
    <TicketDetailPage
      ticket={detail}
      tickets={collection.tickets}
      statuses={collection.statuses}
      types={collection.types}
      kinds={collection.kinds}
      onBack={handleBack}
      onOpen={handleOpen}
      onMove={moveTicket}
      onAction={runAction}
      onSave={saveTicket}
      onDelete={deleteTicket}
    />
  );
}
