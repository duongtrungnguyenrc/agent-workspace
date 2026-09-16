import { useEffect } from "react";
import { io } from "socket.io-client";
import type { TicketChangeEvent } from "../types/kanban";
import type { WorkspaceChangeEvent } from "../types/workspace";

export function useSocketTickets(
  onChanged: (event: TicketChangeEvent) => void,
  onWorkspaceChanged?: (event: WorkspaceChangeEvent) => void,
) {
  useEffect(() => {
    const socket = io("/", {
      transports: ["websocket", "polling"],
      reconnection: true,
    });

    socket.on("tickets:changed", onChanged);
    if (onWorkspaceChanged) socket.on("workspace:changed", onWorkspaceChanged);
    return () => {
      socket.off("tickets:changed", onChanged);
      if (onWorkspaceChanged) socket.off("workspace:changed", onWorkspaceChanged);
      socket.close();
    };
  }, [onChanged, onWorkspaceChanged]);
}
