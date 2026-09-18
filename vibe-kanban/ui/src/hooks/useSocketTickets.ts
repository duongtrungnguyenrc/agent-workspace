import { useEffect } from "react";
import { acquireSocket } from "../lib/socket";
import type { TicketChangeEvent } from "../types/kanban";
import type { WorkspaceChangeEvent } from "../types/workspace";

export function useSocketTickets(
  onChanged: (event: TicketChangeEvent) => void,
  onWorkspaceChanged?: (event: WorkspaceChangeEvent) => void,
  enabled = true,
) {
  useEffect(() => {
    if (!enabled) return;
    const { socket, release } = acquireSocket();

    socket.on("tickets:changed", onChanged);
    if (onWorkspaceChanged) socket.on("workspace:changed", onWorkspaceChanged);
    const handleConnectError = (error: Error) => {
      if (error.message === "authentication required")
        window.dispatchEvent(new Event("vibe-kanban:unauthorized"));
    };
    socket.on("connect_error", handleConnectError);
    return () => {
      socket.off("tickets:changed", onChanged);
      if (onWorkspaceChanged)
        socket.off("workspace:changed", onWorkspaceChanged);
      socket.off("connect_error", handleConnectError);
      release();
    };
  }, [enabled, onChanged, onWorkspaceChanged]);
}
