import { useEffect, useState } from "react";
import { acquireSocket } from "./socket";
import type { PresentMember } from "../types/workspace";

export type PresenceWhere = {
  view: string;
  ticketId?: number | null;
  sessionId?: string | null;
};

/**
 * Who else is in this workspace, and where. Tells the server where this tab is so everyone's roster stays true, and
 * returns the roster the server sends back. The server collapses a person's tabs into one entry, so this is people
 * rather than connections.
 */
export function usePresence(where: PresenceWhere) {
  const [members, setMembers] = useState<PresentMember[]>([]);
  const { view, ticketId, sessionId } = where;

  useEffect(() => {
    const handle = acquireSocket();
    const onChanged = (payload: { members: PresentMember[] }) =>
      setMembers(payload?.members || []);
    handle.socket.on("presence:changed", onChanged);
    return () => {
      handle.socket.off("presence:changed", onChanged);
      handle.release();
    };
  }, []);

  useEffect(() => {
    const handle = acquireSocket();
    const announce = () =>
      handle.socket.emit("presence:here", {
        view,
        ticketId: ticketId ?? undefined,
        sessionId: sessionId ?? undefined,
      });
    announce();
    // A reconnect starts the server's roster from nothing, so say where we are again.
    handle.socket.on("connect", announce);
    return () => {
      handle.socket.off("connect", announce);
      handle.release();
    };
  }, [view, ticketId, sessionId]);

  return members;
}
