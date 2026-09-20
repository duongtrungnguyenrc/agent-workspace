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

  return router;
}
