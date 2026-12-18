import { useEffect, useRef } from "react";
import { acquireSocket } from "../lib/socket";

type Handlers = Record<string, ((payload: any) => void) | undefined>;

/**
 * Subscribes to the shared connection. Handlers are kept in a ref so a component can pass inline callbacks without
 * tearing the subscription down on every render, which is what made streaming feel heavier than it is.
 */
export function useSocketEvents(handlers: Handlers, enabled = true) {
  const current = useRef(handlers);
  current.current = handlers;
  const names = Object.keys(handlers).sort().join(",");

  useEffect(() => {
    if (!enabled) return;
    const { socket, release } = acquireSocket();
    const bound = names
      .split(",")
      .filter(Boolean)
      .map((name) => {
        const listener = (payload: any) => current.current[name]?.(payload);
        socket.on(name, listener);
        return [name, listener] as const;
      });
    return () => {
      for (const [name, listener] of bound) socket.off(name, listener);
      release();
    };
  }, [enabled, names]);
}
