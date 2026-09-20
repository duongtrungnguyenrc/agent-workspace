import type { Server } from "node:http";
import { logger } from "./logging.ts";

/**
 * Moving the listener between loopback and the network without restarting.
 *
 * The subtlety that makes this worth its own file: `server.close()` releases the listening socket straight away but
 * only calls back once every tracked connection has ended — and a websocket stops being tracked by the HTTP server
 * the moment it is upgraded. Waiting for that callback therefore waits for something that never happens, and the
 * workspace is left listening on nothing at all. So the close is issued, the clients are dropped on purpose, and the
 * new address is taken without waiting for a signal that is not coming.
 */
export function createRebinder(options: {
  server: Pick<Server, "close" | "listen" | "once" | "off"> & {
    closeAllConnections?: () => void;
  };
  port: number;
  /** Dropped deliberately: they reconnect, and holding them would hold the old address. */
  disconnectClients?: () => void;
  retries?: number;
  retryDelayMs?: number;
}) {
  const retries = options.retries ?? 10;
  const retryDelayMs = options.retryDelayMs ?? 150;

  const listenOnce = (host: string) =>
    new Promise<void>((resolve, reject) => {
      const onError = (error: Error) => {
        options.server.off("listening", onListening);
        reject(error);
      };
      const onListening = () => {
        options.server.off("error", onError);
        resolve();
      };
      options.server.once("error", onError);
      options.server.once("listening", onListening);
      options.server.listen(options.port, host);
    });

  /** The kernel may hold the old address for a moment, which is a wait rather than a failure. */
  const take = async (host: string) => {
    for (let attempt = 0; ; attempt += 1) {
      try {
        await listenOnce(host);
        return;
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        if (code !== "EADDRINUSE" || attempt >= retries) throw error;
        await new Promise((resolve) => setTimeout(resolve, retryDelayMs));
      }
    }
  };

  return {
    async move(from: string, to: string) {
      if (from === to) return { host: from, moved: false };
      options.disconnectClients?.();
      options.server.closeAllConnections?.();
      options.server.close();
      try {
        await take(to);
      } catch (error) {
        // Whatever else happens, the workspace must not be left with no way in at all.
        try {
          await take(from);
          logger.warn("stayed on the previous address", { host: from });
        } catch {
          logger.error("no address could be taken", { from, to });
        }
        throw error;
      }
      return { host: to, moved: true };
    },
  };
}
