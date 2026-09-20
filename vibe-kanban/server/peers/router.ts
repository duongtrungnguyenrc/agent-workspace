import { Router, type Request, type Response } from "express";

function bearer(req: Request) {
  const header = String(req.headers.authorization || "");
  return header.startsWith("Bearer ") ? header.slice(7) : "";
}

/**
 * The two endpoints one workspace exposes to another.
 *
 * Neither is part of the member session world: a peer is not a person and has no cookie. It presents the secret it
 * was given when the pairing was made, and that is the whole of its identity here.
 */
export function createPeerRouter(options: {
  db: any;
  deps: Record<string, any>;
  identity: () => { name: string; url: string | null };
  onChange?: () => void;
  onCowork?: (entry: any) => void;
  onCoworkMessage?: (entry: any, message: unknown) => void;
  /** This workspace's identity code, which is how the other side will find it again. */
  code?: () => string;
  /** What this side can say about its own half: how far its ticket is along, and whether its agent is running. */
  state?: (entry: any) => unknown;
  /** An open endpoint needs a limit, since anybody on the network can reach it. */
  knockLimit?: (req: Request, res: Response, next: () => void) => void;
}) {
  const { db, deps } = options;
  const router = Router();

  /**
   * The far half of pairing. Public by necessity — whoever is calling has no secret yet, only the code — and the
   * code is the only thing standing here, so every way it can be no good reads the same.
   */
  router.post("/peers/accept", (req, res, next) => {
    try {
      const result = deps.acceptPeer(db, {
        token: req.body?.token,
        url: req.body?.url,
        name: req.body?.name,
        callbackToken: req.body?.callbackToken,
      });
      options.onChange?.();
      const me = options.identity();
      res.status(201).json({
        name: me.name,
        url: me.url,
        // Returned once: they send this back to us, and we keep only its hash.
        token: result.token,
      });
    } catch (error) {
      next(error);
    }
  });

  /**
   * "Are you there?" — answered by anyone holding a live pairing secret, and by nobody else. Answering is also how
   * we learn they are alive, so a link stays up as long as either side keeps calling.
   */
  router.post("/peers/ping", (req: Request, res: Response) => {
    const peer = deps.peerByToken(db, bearer(req));
    if (!peer) return res.status(401).json({ error: "not paired" });
    deps.recordPeerPong(db, peer.id);
    options.onChange?.();
    const me = options.identity();
    res.json({
      pong: true,
      name: me.name,
      url: me.url,
      at: new Date().toISOString(),
    });
  });

  /**
   * Another workspace asking this one to take part of a ticket. Nothing is imposed: it is recorded as a request,
   * and this side decides whether to work it — with its own agent, on its own machine.
   */
  router.post("/peers/cowork", (req: Request, res: Response) => {
    const peer = deps.peerByToken(db, bearer(req));
    if (!peer) return res.status(401).json({ error: "not paired" });
    const entry = deps.recordCoworkReceived(db, {
      peerUrl: peer.url,
      peerName: peer.name,
      remoteTicketId: req.body?.ticketId,
      title: req.body?.title,
      part: req.body?.part,
      // The link they sent opens that one ticket on their workspace, and nothing else of it.
      invite: req.body?.invite,
    });
    options.onCowork?.(entry);
    res.status(201).json({ received: true, id: entry.id });
  });

  /**
   * A workspace on this network asking this one to co-work a ticket, with no pairing behind it.
   *
   * Deliberately open, and deliberately harmless: it records a request and grants nothing. What it carries is a
   * join code the other side minted, scoped to one ticket — the same thing they would have sent by hand. Somebody
   * here still has to open it, which is where the decision is made.
   */
  router.post("/peers/cowork-request", options.knockLimit || ((_q, _s, next) => next()), (req: Request, res: Response) => {
    const from = String(req.body?.from || "").trim();
    const code = String(req.body?.code || "").trim();
    if (!from || !code)
      return res.status(400).json({ error: "a request needs a workspace and a code" });
    const entry = deps.recordCoworkReceived(db, {
      // No address is stored: the code is what finds them, wherever they are.
      peerUrl: String(req.body?.url || "http://0.0.0.0"),
      peerName: from,
      remoteTicketId: req.body?.ticketId,
      title: req.body?.title,
      part: req.body?.part,
      invite: code,
    });
    options.onCowork?.(entry);
    res.status(201).json({ received: true });
  });

  /**
   * What one workspace tells another about a ticket they are co-working.
   *
   * Deliberately small: a title, what the work is, and what this side has been asked to look at. It is a message
   * about the work, not a window into the workspace — there is no path from here to anything else.
   */
  const payloadFor = (ticketId: number | null) => {
    if (!ticketId) return null;
    try {
      const ticket = deps.ticketWithGuidance(db, ticketId);
      return {
        id: ticket.id,
        title: ticket.title,
        kind: ticket.kind || null,
        raw_requirement: ticket.raw_requirement || "",
        specification: ticket.specification || "",
      };
    } catch {
      return null;
    }
  };

  /**
   * Taking up an invitation, answered by the workspace that sent it.
   *
   * They present the secret from the invitation and mint one for us to use back. Neither side gets a session on
   * the other, now or later: what they hold afterwards is good for this one ticket's endpoints and nothing else.
   */
  router.post("/cowork/accept", options.knockLimit || ((_q, _s, next) => next()), (req: Request, res: Response, next) => {
    try {
      const entry = deps.acceptCowork(db, {
        token: req.body?.token,
        callbackToken: req.body?.callbackToken,
        name: req.body?.name,
        url: req.body?.url,
        code: req.body?.code,
        remoteTicketId: req.body?.ticketId,
      });
      const me = options.identity();
      options.onCowork?.(entry);
      res.status(201).json({
        name: me.name,
        code: options.code?.() || "",
        part: entry.part,
        ticket: payloadFor(entry.ticketId),
      });
    } catch (error) {
      next(error);
    }
  });

  /** Everything below needs the secret that was exchanged, and works on that one row. */
  const coworking = (req: Request, res: Response) => {
    const entry = deps.coworkByToken(db, bearer(req));
    if (!entry) {
      res.status(401).json({ error: "not co-working" });
      return null;
    }
    return entry;
  };

  /** Asking again for the work, because their side of it may have moved on since. */
  router.get("/cowork/ticket", (req: Request, res: Response) => {
    const entry = coworking(req, res);
    if (!entry) return;
    res.json({ part: entry.part, status: entry.status, ticket: payloadFor(entry.ticketId) });
  });

  /**
   * A turn in the shared conversation: a person talking, or an agent's turn mirrored across so the other side
   * sees it as it happens. It is recorded and shown; nothing here is executed.
   */
  router.post("/cowork/message", (req: Request, res: Response, next) => {
    try {
      const entry = coworking(req, res);
      if (!entry) return;
      const message = deps.addCoworkMessage(db, {
        id: req.body?.id,
        coworkId: entry.id,
        origin: "theirs",
        kind: req.body?.kind,
        author: req.body?.author || entry.peerName,
        body: req.body?.body,
        metadata: req.body?.metadata,
        createdAt: req.body?.createdAt,
      });
      options.onCoworkMessage?.(entry, message);
      res.status(201).json({ received: true });
    } catch (error) {
      next(error);
    }
  });

  /** The work divided: what this side is being asked to take on, decided by the orchestration on theirs. */
  router.post("/cowork/part", (req: Request, res: Response, next) => {
    try {
      const entry = coworking(req, res);
      if (!entry) return;
      const updated = deps.setCoworkPart(db, {
        id: entry.id,
        part: req.body?.part,
        status: req.body?.status,
      });
      options.onCowork?.(updated);
      res.json({ part: updated.part, status: updated.status });
    } catch (error) {
      next(error);
    }
  });

  /**
   * "Are you still on this?" — the co-work equivalent of a pairing's ping, and answered the same way.
   *
   * Two workspaces can drift apart for ordinary reasons: a laptop shuts, a network changes, an invitation is
   * never opened. Without this, a link that died looked identical to one that was working, and the only visible
   * consequence was that the ticket could not be offered again. Now silence is visible, and re-inviting is a
   * button rather than a puzzle.
   */
  router.post("/cowork/ping", (req: Request, res: Response) => {
    const entry = coworking(req, res);
    if (!entry) return;
    deps.recordCoworkPong(db, entry.id);
    const me = options.identity();
    options.onCowork?.(deps.coworkById(db, entry.id));
    if (req.body?.state)
      deps.setCoworkPeerState(db, { id: entry.id, state: req.body.state });
    res.json({
      pong: true,
      name: me.name,
      code: options.code?.() || "",
      status: entry.status,
      part: entry.part,
      // Carried on the heartbeat so the other side's progress stays fresh without anybody asking for it.
      state: options.state?.(entry) || {},
      at: new Date().toISOString(),
    });
  });

  /**
   * The shared plan, exchanged in one call.
   *
   * They send their copy of the list and what they can say about their own side — how far their ticket is along,
   * whether their agent is running — and get ours back. One call rather than two because the two halves are
   * always wanted together: a list of parts with no progress against them answers half the question.
   */
  router.post("/cowork/plan", (req: Request, res: Response, next) => {
    try {
      const entry = coworking(req, res);
      if (!entry) return;
      deps.mergeCoworkParts(db, {
        coworkId: entry.id,
        parts: Array.isArray(req.body?.parts) ? req.body.parts : [],
      });
      if (req.body?.state)
        deps.setCoworkPeerState(db, { id: entry.id, state: req.body.state });
      // Which plan is on the table is the leader's to say. A participant follows it; a leader ignores what
      // comes back, or two sides would renumber each other and no approval would ever hold.
      // A participant tells the leader what it has approved on the way past; the leader is the one keeping score.
      if (entry.role === "leader" && req.body?.approved !== undefined)
        deps.recordCoworkApproval(db, {
          id: entry.id,
          revision: Number(req.body.approved) || 0,
        });
      if (entry.role === "participant" && Number(req.body?.revision))
        deps.adoptCoworkRevision(db, {
          id: entry.id,
          revision: Number(req.body.revision),
        });
      deps.recordCoworkPong(db, entry.id);
      const updated = deps.coworkById(db, entry.id);
      options.onCowork?.(updated);
      res.json({
        parts: deps.listCoworkParts(db, { coworkId: entry.id }),
        state: options.state?.(entry) || {},
        revision: updated.planRevision,
        approved: updated.approvedRevision,
      });
    } catch (error) {
      next(error);
    }
  });

  /** Where they have got to: working it, wanting it reviewed, done with it. */
  router.post("/cowork/status", (req: Request, res: Response, next) => {
    try {
      const entry = coworking(req, res);
      if (!entry) return;
      const updated = deps.setCoworkStatus(db, {
        id: entry.id,
        status: req.body?.status,
      });
      // What they call it on their machine, which they only know once they have written it.
      if (Number(req.body?.ticketId))
        db.prepare(
          "UPDATE ticket_cowork SET remote_ticket_id = ? WHERE id = ?",
        ).run(Number(req.body.ticketId), entry.id);
      options.onCowork?.(deps.coworkById(db, entry.id));
      res.json({ status: updated.status });
    } catch (error) {
      next(error);
    }
  });

  return router;
}
