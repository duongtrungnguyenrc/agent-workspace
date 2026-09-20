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
  /** This workspace's identity code, so the other side can find it again after it moves. */
  code?: () => string;
  /** Where the workspace with this code is answering, right now. */
  resolve?: (code: string) => string | null;
  onCowork?: (entry: any) => void;
  onCoworkMessage?: (entry: any, message: unknown) => void;
  /** What this side can say about its own half of a co-worked ticket. */
  state?: (entry: any) => unknown;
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

  /**
   * Where a co-worked workspace is, at the moment of asking.
   *
   * The code is what it is called; the address is where it last answered. Asking the network first is what makes
   * an invitation survive their laptop moving desks — the stored address is only a fallback for when nothing on
   * this network is announcing that code, which is the case across a tunnel.
   */
  const ourSecret = (id: string) =>
    db.prepare("SELECT our_token FROM ticket_cowork WHERE id = ?").get(id)
      ?.our_token || "";

  const addressOf = (entry: { peerCode?: string; peerUrl?: string }) =>
    (entry.peerCode ? options.resolve?.(entry.peerCode) : null) ||
    entry.peerUrl ||
    null;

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
     * Asking another workspace to take part of a ticket.
     *
     * One path whether they are paired with us or not, because pairing was never what made this legitimate: a
     * secret is minted for this ticket alone, the invitation carries it, and that secret is the only thing the
     * other side will ever hold of this workspace. Nothing about the rest of it is reachable with it.
     */
    async ask(input: {
      peerUrl: string;
      peerName: string;
      peerCode: string;
      ticketId: number;
      title: string;
      part: string;
    }) {
      const me = options.identity();
      const opened = deps.openCowork(db, {
        ticketId: input.ticketId,
        peerUrl: input.peerUrl,
        peerName: input.peerName,
        peerCode: input.peerCode,
        part: input.part,
      });
      // What they are given names this workspace and carries the secret for this ticket, and is never stored here.
      const joinCode = `${options.code?.() || ""}#${opened.secret}`;
      const paired = deps
        .listPeers(db)
        .find((peer: any) => peer.url === deps.peerUrl(input.peerUrl));
      const body = {
        from: me.name,
        url: me.url,
        code: joinCode,
        invite: joinCode,
        ticketId: input.ticketId,
        title: input.title,
        part: input.part,
      };
      if (paired) {
        const secret = db
          .prepare(
            "SELECT our_token FROM workspace_peers WHERE url = ? AND revoked_at IS NULL",
          )
          .get(deps.peerUrl(input.peerUrl))?.our_token;
        await call(deps.peerUrl(input.peerUrl), "/api/peers/cowork", secret, body);
      } else {
        await call(deps.peerUrl(input.peerUrl), "/api/peers/cowork-request", "", body);
      }
      return { ...opened, secret: undefined, joinCode };
    },

    /**
     * Taking up an invitation that arrived here.
     *
     * Their workspace is asked what the work is; a ticket for it is written **here**, in this workspace's own
     * numbering, owned by this workspace entirely — its agent, its providers, its branch. Nobody visits anybody:
     * two independent machines end up holding the same piece of work, each in its own terms.
     */
    async accept(id: string) {
      const entry = deps.coworkById(db, id);
      if (!entry) throw new Error("that invitation is no longer here");
      const parsed = deps.parseJoinCode(entry.joinCode);
      if (!parsed?.token) throw new Error("that invitation carries no secret");
      const url =
        (parsed.code ? options.resolve?.(parsed.code) : null) ||
        parsed.url ||
        addressOf(entry);
      if (!url)
        throw new Error(
          parsed.code
            ? `no workspace called ${parsed.code} is announcing itself on this network`
            : "there is nowhere to answer that invitation",
        );

      const me = options.identity();
      const callbackToken = deps.newPeerSecret();
      const answer = await call(url, "/api/cowork/accept", "", {
        token: parsed.token,
        callbackToken,
        name: me.name,
        url: me.url,
        code: options.code?.() || "",
      });

      deps.completeCowork(db, {
        id: entry.id,
        status: "accepted",
        // The invitation's own secret is what we present from here on: they kept its hash when they minted it.
        ourToken: parsed.token,
        peerName: answer?.name || entry.peerName,
        peerCode: answer?.code || entry.peerCode || parsed.code || "",
        peerUrl: url,
        remoteTicketId: answer?.ticket?.id || entry.remoteTicketId,
      });
      // And the one we just minted is what we will accept from them. Symmetric, like a pairing, and good for
      // this ticket alone — neither secret opens anything else on either machine.
      db.prepare(
        "UPDATE ticket_cowork SET their_token_hash = ? WHERE id = ?",
      ).run(deps.hashToken(callbackToken), entry.id);

      const mirrored = deps.mirrorCoworkTicket(db, {
        id: entry.id,
        ticket: answer?.ticket || { title: entry.title },
      });
      if (answer?.part)
        deps.setCoworkPart(db, {
          id: entry.id,
          part: answer.part,
          status: "accepted",
        });
      // They knew what they were sharing; they did not know what we would call it. Now they do, which is what
      // lets either side say "their number 4" and mean something.
      await call(url, "/api/cowork/status", parsed.token, {
        status: "accepted",
        ticketId: mirrored.ticket.id,
      }).catch(() => undefined);

      const current = deps.coworkById(db, entry.id);
      options.onCowork?.(current);
      return { cowork: current, ticket: mirrored.ticket };
    },

    /** Saying something into the shared conversation, and putting it in front of them too. */
    async say(input: {
      id: string;
      kind?: string;
      author?: string;
      body: string;
      metadata?: unknown;
    }) {
      const entry = deps.coworkById(db, input.id);
      if (!entry) throw new Error("that co-work link is no longer here");
      const message = deps.addCoworkMessage(db, {
        coworkId: entry.id,
        origin: "ours",
        kind: input.kind || "note",
        author: input.author || options.identity().name,
        body: input.body,
        metadata: input.metadata,
      });
      options.onCoworkMessage?.(entry, message);
      const url = addressOf(entry);
      if (url && entry.live)
        await call(url, "/api/cowork/message", ourSecret(entry.id), {
          id: message.id,
          kind: message.kind,
          author: message.author,
          body: message.body,
          metadata: message.metadata,
          createdAt: message.createdAt,
        }).catch((error) => {
          // Their being unreachable does not lose what was said: it is here, and syncs when they are back.
          logger.info("co-work message not delivered", {
            id: entry.id,
            error: error instanceof Error ? error.message : String(error),
          });
        });
      return message;
    },

    /** Handing over the part of the work this side's orchestration decided is theirs. */
    async assign(input: { id: string; part: string; status?: string }) {
      const entry = deps.coworkById(db, input.id);
      if (!entry) throw new Error("that co-work link is no longer here");
      const updated = deps.setCoworkPart(db, {
        id: entry.id,
        part: input.part,
        status: input.status || "working",
      });
      const url = addressOf(entry);
      if (url && entry.live)
        await call(url, "/api/cowork/part", ourSecret(entry.id), {
          part: updated.part,
          status: updated.status,
        });
      options.onCowork?.(updated);
      return updated;
    },

    /**
     * Exchanging the shared plan and each side's progress.
     *
     * Both halves in one call, and symmetric: we send our copy of the list and what we can say about our own
     * side, and merge back whatever they send. Neither side is in charge of the list — items merge by the clock,
     * per item — so two people editing different parts at once end up with the same list without a negotiation.
     */
    async syncPlan(id: string) {
      const entry = deps.coworkById(db, id);
      if (!entry?.live) return null;
      const url = addressOf(entry);
      if (!url) return null;
      const answer = await call(url, "/api/cowork/plan", ourSecret(entry.id), {
        parts: deps.listCoworkParts(db, { coworkId: entry.id }),
        state: options.state?.(entry) || {},
        revision: entry.planRevision,
        approved: entry.approvedRevision,
      });
      if (Array.isArray(answer?.parts))
        deps.mergeCoworkParts(db, { coworkId: entry.id, parts: answer.parts });
      if (answer?.state)
        deps.setCoworkPeerState(db, { id: entry.id, state: answer.state });
      // A leader learns whether they have approved; a participant learns which plan is on the table.
      if (entry.role === "participant" && Number(answer?.revision))
        deps.adoptCoworkRevision(db, {
          id: entry.id,
          revision: Number(answer.revision),
        });
      if (entry.role === "leader" && Number(answer?.approved) >= 0)
        deps.recordCoworkApproval(db, {
          id: entry.id,
          revision: Number(answer?.approved) || 0,
        });
      const updated = deps.coworkById(db, entry.id);
      options.onCowork?.(updated);
      return updated;
    },

    /** Where this side has got to, told to the other side as well as recorded here. */
    async report(input: { id: string; status: string }) {
      const entry = deps.coworkById(db, input.id);
      if (!entry) throw new Error("that co-work link is no longer here");
      const updated = deps.setCoworkStatus(db, {
        id: entry.id,
        status: input.status,
      });
      const url = addressOf(entry);
      if (url && entry.live)
        await call(url, "/api/cowork/status", ourSecret(entry.id), {
          status: updated.status,
        }).catch(() => undefined);
      options.onCowork?.(updated);
      return updated;
    },

    /**
     * One round of "are you still on this?" to every live co-work link.
     *
     * Same shape as the pairing ping and for the same reason: each side decides for itself whether the other is
     * there, and silence is the only evidence there is. A link that has gone quiet stays in place — nothing is
     * lost and nothing is revoked — it simply stops claiming to be live, which is what lets the ticket be
     * offered again instead of sitting there looking asked-for.
     */
    async sweepCowork() {
      const links = deps.liveCowork(db);
      await Promise.all(
        links.map(async (link: any) => {
          const url = addressOf(link);
          if (!url) return;
          deps.recordCoworkPing(db, link.id);
          try {
            // The heartbeat carries the plan with it: staying in touch and staying in sync are the same round.
            const answer = await call(
              url,
              "/api/cowork/ping",
              ourSecret(link.id),
              { state: options.state?.(link) || {} },
            );
            deps.recordCoworkPong(db, link.id);
            if (answer?.state)
              deps.setCoworkPeerState(db, { id: link.id, state: answer.state });
            await this.syncPlan(link.id).catch(() => undefined);
          } catch (error) {
            logger.info("co-worker did not answer", {
              id: link.id,
              peer: link.peerName,
              error: error instanceof Error ? error.message : String(error),
            });
          }
        }),
      );
      for (const link of deps.liveCowork(db)) options.onCowork?.(link);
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
      // Called on its own schedule, because neither side is in charge of the other. Pairings and co-work links
      // are asked in the same round: both are "are you there?", and both are only ever answered by silence.
      const round = () => {
        void this.ping().catch(() => undefined);
        void this.sweepCowork().catch(() => undefined);
      };
      timer = setInterval(round, options.intervalMs ?? PING_INTERVAL_MS);
      round();
    },

    stop() {
      if (timer) clearInterval(timer);
      timer = null;
    },
  };
}
