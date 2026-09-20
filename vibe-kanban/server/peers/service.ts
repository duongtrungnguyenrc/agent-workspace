import { logger } from "../logging.ts";

/**
 * Keeping two independent workspaces in touch.
 *
 * Neither is a server to the other. Each one calls the other on its own schedule and answers when called, and each
 * decides for itself whether the other is there — silence is the only evidence, so it is what decides. Nothing here
 * moves work or data; it establishes that a link exists and is alive, which is what everything built on top needs
 * before it can mean anything.
 *
 * Both halves are deliberately symmetric: ping out, pong back, and either side can hang up without asking.
 */

export const PING_INTERVAL_MS = 30_000;
const PING_TIMEOUT_MS = 8_000;

export type PeerService = ReturnType<typeof createPeerService>;

export function createPeerService(options: {
  db: any;
  deps: Record<string, any>;
  /** How this workspace refers to itself when it calls somebody. */
  identity: () => { name: string; url: string | null };
  onChange?: (peers: any[]) => void;
  fetchImpl?: typeof fetch;
  intervalMs?: number;
}) {
  const { db, deps } = options;
  const fetchImpl = options.fetchImpl || fetch;
  let timer: ReturnType<typeof setInterval> | null = null;

  const publish = () => options.onChange?.(deps.listPeers(db));

  const call = async (
    url: string,
    path: string,
    token: string,
    body: unknown,
  ) => {
    const response = await fetchImpl(`${url}${path}`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        // The pairing secret is what identifies us; there is no session and no cookie between workspaces.
        authorization: `Bearer ${token}`,
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(PING_TIMEOUT_MS),
    });
    const text = await response.text();
    let payload: any = null;
    try {
      payload = text ? JSON.parse(text) : null;
    } catch {
      payload = null;
    }
    if (!response.ok)
      throw new Error(
        payload?.error || `the other workspace answered ${response.status}`,
      );
    return payload;
  };

  return {
    /**
     * Pairing with a workspace that gave us a code. We generate the secret they will use for us and send it with
     * the request; they answer with the one we use for them. After this neither side needs the code again.
     */
    async pair(input: { url: string; token: string }) {
      const me = options.identity();
      const peer = await deps.pairPeer(db, {
        url: input.url,
        token: input.token,
        selfUrl: me.url,
        selfName: me.name,
        fetchImpl,
      });
      publish();
      logger.info("paired with a workspace", {
        url: peer.url,
        name: peer.name,
      });
      return peer;
    },

    /**
     * Asking a paired workspace to take part of a ticket. Their agent does it on their machine; all that travels is
     * what the work is.
     */
    async invite(input: {
      peerUrl: string;
      ticketId: number;
      title: string;
      part: string;
      /** A link that opens this ticket and nothing else. Co-work is on a ticket, not on a workspace. */
      invite: string;
    }) {
      const secret = db
        .prepare(
          "SELECT our_token FROM workspace_peers WHERE url = ? AND revoked_at IS NULL",
        )
        .get(deps.peerUrl(input.peerUrl))?.our_token;
      if (!secret) throw new Error("that workspace is not paired with this one");
      await call(deps.peerUrl(input.peerUrl), "/api/peers/cowork", secret, {
        ticketId: input.ticketId,
        title: input.title,
        part: input.part,
        invite: input.invite,
      });
      return deps.recordCoworkSent(db, {
        ticketId: input.ticketId,
        peerUrl: input.peerUrl,
        peerName:
          deps
            .listPeers(db)
            .find((peer: any) => peer.url === deps.peerUrl(input.peerUrl))?.name ||
          "Vibe Kanban",
        title: input.title,
        part: input.part,
        status: "invited",
      });
    },

    /**
     * Asking a workspace we merely found on the network, rather than one we are paired with. It is the same thing
     * as handing over the code, minus the handing over.
     */
    async knock(input: {
      peerUrl: string;
      peerName: string;
      ticketId: number;
      title: string;
      part: string;
      code: string;
    }) {
      const me = options.identity();
      await call(deps.peerUrl(input.peerUrl), "/api/peers/cowork-request", "", {
        from: me.name,
        url: me.url,
        ticketId: input.ticketId,
        title: input.title,
        part: input.part,
        code: input.code,
      });
      return deps.recordCoworkSent(db, {
        ticketId: input.ticketId,
        peerUrl: input.peerUrl,
        peerName: input.peerName,
        title: input.title,
        part: input.part,
        status: "invited",
      });
    },

    /** One round of "are you there?" to everyone we are paired with. */
    async ping() {
      const peers = deps.listPeers(db);
      const me = options.identity();
      await Promise.all(
        peers.map(async (peer: any) => {
          const secret = db
            .prepare("SELECT our_token FROM workspace_peers WHERE id = ?")
            .get(peer.id)?.our_token;
          if (!secret) return;
          try {
            await call(peer.url, "/api/peers/ping", secret, {
              name: me.name,
              url: me.url,
            });
            deps.recordPeerPing(db, peer.id, true);
          } catch (error) {
            deps.recordPeerPing(db, peer.id, false);
            // A workspace that is simply asleep is the normal case, so this is not an error.
            logger.info("peer did not answer", {
              url: peer.url,
              error: error instanceof Error ? error.message : String(error),
            });
          }
        }),
      );
      publish();
      return deps.listPeers(db);
    },

    start() {
      if (timer) return;
      // Called on its own schedule, because neither side is in charge of the other.
      timer = setInterval(
        () => void this.ping().catch(() => undefined),
        options.intervalMs ?? PING_INTERVAL_MS,
      );
      void this.ping().catch(() => undefined);
    },

    stop() {
      if (timer) clearInterval(timer);
      timer = null;
    },
  };
}
