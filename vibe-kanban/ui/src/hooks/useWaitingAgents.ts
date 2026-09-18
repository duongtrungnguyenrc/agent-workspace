import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "../lib/api";
import { acquireSocket } from "../lib/socket";
import type { WaitingAgentInput } from "../types/gateway";

// The events that change whether an agent is blocked. The rest of the gateway channel is conversation traffic.
const WAITING_EVENTS = new Set([
  "input.requested",
  "input.cancelled",
  "input.answered",
  "run.status",
  "runtime.terminal",
]);
const keyOf = (item: WaitingAgentInput) =>
  `${item.sessionId}:${item.requestId}`;

/**
 * What every agent in the workspace is blocked on. An approval nobody sees is an agent that never finishes, so the app
 * shell watches for it instead of leaving it to whichever screen happens to be open.
 */
export function useWaitingAgents(
  enabled: boolean,
  onArrived?: (request: WaitingAgentInput) => void,
) {
  const [waiting, setWaiting] = useState<WaitingAgentInput[]>([]);
  const known = useRef<Set<string>>(new Set());
  // Requests that were already waiting when the app opened are not news, so the first load only takes stock.
  const seeded = useRef(false);
  const announce = useRef(onArrived);
  announce.current = onArrived;

  const load = useCallback(async () => {
    let items: WaitingAgentInput[];
    try {
      items = await api.waitingAgentInputs();
    } catch {
      return;
    }
    setWaiting(items);
    if (seeded.current)
      for (const item of items)
        if (!known.current.has(keyOf(item))) announce.current?.(item);
    known.current = new Set(items.map(keyOf));
    seeded.current = true;
  }, []);

  useEffect(() => {
    if (!enabled) {
      setWaiting([]);
      known.current = new Set();
      seeded.current = false;
      return;
    }
    void load();
    const { socket, release } = acquireSocket();
    let timer: number | undefined;
    const refresh = (event: { type?: string }) => {
      if (event?.type && !WAITING_EVENTS.has(event.type)) return;
      window.clearTimeout(timer);
      timer = window.setTimeout(() => void load(), 150);
    };
    socket.on("gateway:event", refresh);
    return () => {
      window.clearTimeout(timer);
      socket.off("gateway:event", refresh);
      release();
    };
  }, [enabled, load]);

  return { waiting, reload: load };
}
