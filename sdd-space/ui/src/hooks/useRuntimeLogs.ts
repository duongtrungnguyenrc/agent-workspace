import { useEffect, useRef, useState } from "react";
import { api } from "@/lib/api";
import { acquireSocket } from "@/lib/socket";
import { mergeLogs, type RuntimeLog } from "@/lib/runtime-logs";

export function useRuntimeLogs(paused: boolean) {
  const [rows, setRows] = useState<RuntimeLog[]>([]);
  const [status, setStatus] = useState("Connecting");
  const [gap, setGap] = useState(false);
  const cursor = useRef(0);
  useEffect(() => {
    if (paused) return;
    const { socket, release } = acquireSocket();
    const controller = new AbortController();
    let busy = false,
      pending = false;
    let retry: number | undefined;
    async function sync() {
      if (controller.signal.aborted) return;
      if (busy) {
        pending = true;
        return;
      }
      busy = true;
      window.clearTimeout(retry);
      try {
        const { events, truncated } = await api.runtimeLogs(cursor.current, controller.signal);
        if (controller.signal.aborted) return;
        if (truncated && cursor.current) setGap(true);
        if (events.length) {
          cursor.current = events[0].id;
          setRows((previous) => mergeLogs(previous, events));
        }
        setStatus(socket.connected ? "Live" : "Reconnecting");
      } catch {
        if (!controller.signal.aborted) {
          setStatus("Retrying");
          retry = window.setTimeout(sync, 3000);
        }
      } finally {
        busy = false;
        if (pending) {
          pending = false;
          void sync();
        }
      }
    }
    const connect = () => {
      socket.emit("runtime:watch", true);
      void sync();
    };
    const changed = (id: number) => {
      if (id > cursor.current) void sync();
    };
    const disconnect = () => setStatus("Reconnecting");
    socket.on("connect", connect);
    socket.on("disconnect", disconnect);
    socket.on("connect_error", disconnect);
    socket.on("runtime:changed", changed);
    setStatus("Connecting");
    if (socket.connected) connect();
    else void sync();
    return () => {
      controller.abort();
      window.clearTimeout(retry);
      socket.off("connect", connect);
      socket.off("disconnect", disconnect);
      socket.off("connect_error", disconnect);
      socket.off("runtime:changed", changed);
      if (socket.connected) socket.emit("runtime:watch", false);
      release();
    };
  }, [paused]);
  return { rows, status: paused ? "Paused" : status, gap };
}
