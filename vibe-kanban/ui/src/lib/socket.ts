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

/**
 * Trying again after signing in.
 *
 * The connection is opened as the app starts, which on a workspace that asks for a password is before anyone has
 * given one — so the server refuses it, and socket.io stops retrying a refusal. The cookie it was missing exists
 * the moment the password is accepted, and every panel is still holding this same socket, so reconnecting it here
 * brings all of them back to life rather than leaving the app live-looking and stale until a manual reload.
 */
export function reconnectSocket() {
  if (socket && !socket.connected) socket.connect();
}
