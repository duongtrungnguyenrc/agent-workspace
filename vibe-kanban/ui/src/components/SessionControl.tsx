import { useCallback, useEffect, useState } from "react";
import { HandIcon, EyeIcon } from "lucide-react";
import { api } from "../lib/api";
import type { SessionHolder } from "../types/gateway";
import { Button } from "@/components/ui/button";

/** Well inside the two minutes the server allows before a claim goes stale. */
const HEARTBEAT_MS = 30_000;

/**
 * Who is steering this session. Several people can watch one agent; only one can talk to it, because two people
 * typing into the same turn produce instructions that contradict each other halfway through a tool call.
 *
 * Holding is by heartbeat, so closing this tab hands the session back rather than locking it.
 */
export function useSessionControl(
  sessionId: string | null,
  selfId?: string | null,
) {
  const [holder, setHolder] = useState<SessionHolder | null>(null);
  const [busy, setBusy] = useState(false);

  const refresh = useCallback(async () => {
    if (!sessionId) return setHolder(null);
    try {
      setHolder((await api.sessionControl(sessionId)).holder);
    } catch {
      /* A session that has gone away has no holder worth reporting. */
    }
  }, [sessionId]);

  useEffect(() => {
    refresh();
  }, [refresh]);

  // Keep the claim alive only while this tab actually holds it.
  const holding = Boolean(holder && selfId && holder.memberId === selfId);
  useEffect(() => {
    if (!sessionId || !holding) return;
    const timer = window.setInterval(() => {
      api.heartbeatSession(sessionId).catch(() => undefined);
    }, HEARTBEAT_MS);
    return () => window.clearInterval(timer);
  }, [sessionId, holding]);

  // Poll, because someone else taking or releasing the session is news this tab has to hear.
  useEffect(() => {
    if (!sessionId) return;
    const timer = window.setInterval(refresh, 10_000);
    return () => window.clearInterval(timer);
  }, [sessionId, refresh]);

  const take = useCallback(
    async (force = false) => {
      if (!sessionId) return;
      setBusy(true);
      try {
        const result = await api.claimSession(sessionId, force);
        setHolder(result.holder);
      } finally {
        setBusy(false);
        refresh();
      }
    },
    [sessionId, refresh],
  );

  const release = useCallback(async () => {
    if (!sessionId) return;
    setBusy(true);
    try {
      await api.releaseSession(sessionId);
      setHolder(null);
    } finally {
      setBusy(false);
      refresh();
    }
  }, [sessionId, refresh]);

  return {
    holder,
    holding,
    /** Nobody holding it means the next person to speak takes it, so sending stays available. */
    canSteer: !holder || holding,
    busy,
    take,
    release,
    refresh,
  };
}

export function SessionControlBanner({
  control,
  isOwner,
}: {
  control: ReturnType<typeof useSessionControl>;
  isOwner: boolean;
}) {
  const { holder, holding, busy, take, release } = control;
  if (!holder) return null;

  if (holding)
    return (
      <div className="flex items-center justify-between gap-2 border-b bg-muted/40 px-3 py-1.5 text-xs">
        <span className="flex items-center gap-1.5 text-muted-foreground">
          <HandIcon className="size-3.5" /> You are steering this session.
        </span>
        <Button
          size="sm"
          variant="ghost"
          disabled={busy}
          onClick={() => release()}
        >
          Hand over
        </Button>
      </div>
    );

  return (
    <div className="flex items-center justify-between gap-2 border-b bg-amber-500/10 px-3 py-1.5 text-xs">
      <span className="flex items-center gap-1.5 text-amber-700 dark:text-amber-400">
        <EyeIcon className="size-3.5" />
        {holder.displayName} is steering this session. You can watch.
      </span>
      {isOwner ? (
        <Button
          size="sm"
          variant="outline"
          disabled={busy}
          onClick={() => take(true)}
        >
          Take control
        </Button>
      ) : null}
    </div>
  );
}
