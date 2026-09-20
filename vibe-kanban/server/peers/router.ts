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
  onCowork?: (entry: unknown) => void;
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

  return router;
}
