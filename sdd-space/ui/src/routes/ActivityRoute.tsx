import { useCallback, useEffect, useRef, useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import { ActivityPage } from "@/components/ActivityPage";
import { useWorkspaceActions, useWorkspaceState } from "@/context/WorkspaceContext";
import { api } from "@/lib/api";
import type { ActivityEvent } from "@/types/kanban";

const ACTIVITY_PAGE_SIZE = 50;

function mergeEvents(incoming: ActivityEvent[], current: ActivityEvent[]) {
  const byId = new Map<number, ActivityEvent>();
  for (const event of [...incoming, ...current]) byId.set(event.id, event);
  return [...byId.values()].sort((a, b) => b.id - a.id);
}

export function ActivityRoute() {
  const navigate = useNavigate();
  const { ticketRevision } = useWorkspaceState();
  const { setError } = useWorkspaceActions();
  const [activity, setActivity] = useState<ActivityEvent[]>([]);
  const [cursor, setCursor] = useState<number | null>(null);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(false);
  const loadingRef = useRef(false);

  useEffect(() => {
    let cancelled = false;
    api
      .activity({ limit: ACTIVITY_PAGE_SIZE })
      .then((data) => {
        if (cancelled) return;
        setActivity((current) => {
          const oldestIncoming = data.events[data.events.length - 1]?.id;
          const contiguous = current.length > 0 && oldestIncoming !== undefined && oldestIncoming <= current[0].id + 1;
          if (!contiguous) {
            setCursor(data.next_cursor);
            setHasMore(data.has_more);
            return data.events;
          }
          return mergeEvents(data.events, current);
        });
        setError(null);
      })
      .catch((err) => {
        if (!cancelled) setError(err instanceof Error ? err.message : "Failed to load activity");
      });
    return () => {
      cancelled = true;
    };
  }, [setError, ticketRevision]);

  const loadMore = useCallback(async () => {
    if (loadingRef.current || !hasMore || !cursor) return;
    loadingRef.current = true;
    setLoading(true);
    try {
      const data = await api.activity({ limit: ACTIVITY_PAGE_SIZE, before: cursor });
      setActivity((current) => mergeEvents(current, data.events));
      setCursor(data.next_cursor);
      setHasMore(data.has_more);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load older activity");
    } finally {
      loadingRef.current = false;
      setLoading(false);
    }
  }, [cursor, hasMore, setError]);

  return (
    <ActivityPage
      events={activity}
      hasMore={hasMore}
      loading={loading}
      onLoadMore={loadMore}
      onBack={() => void navigate({ to: "/" })}
      onOpen={(id) => void navigate({ to: "/tickets/$ticketId", params: { ticketId: String(id) } })}
    />
  );
}
