import { io, type Socket } from "socket.io-client";

/**
 * One connection for the whole app. Every panel wants the same two channels, and a socket per panel meant the board,
 * the drawer, the ticket and Operations each held their own, multiplying reconnects and duplicate work on every event.
 */
let socket: Socket | null = null;
let holders = 0;

export function acquireSocket() {
  if (!socket)
    socket = io("/", {
      transports: ["websocket", "polling"],
      reconnection: true,
    });
  holders += 1;
  const current = socket;
  let released = false;
  return {
    socket: current,
    release() {
      if (released) return;
      released = true;
      holders = Math.max(0, holders - 1);
      // Kept open while anything is still listening: closing and reopening costs a handshake per navigation.
      if (holders === 0 && socket === current) {
        socket.close();
        socket = null;
      }
    },
  };
}
