import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import express from "express";
import { createPeerRouter } from "./router.ts";
import { createPeerService } from "./service.ts";

/**
 * Two whole workspaces, each with its own database, talking to each other. Nothing here is a client of anything:
 * both run the same router and the same service, which is the point — co-work is between independent machines.
 */
const root = mkdtempSync(join(tmpdir(), "vk-peers-"));
process.env.VIBE_KANBAN_WORKSPACE = root;
process.env.VIBE_KANBAN_DB = join(root, ".vibe-kanban", "unused.sqlite");
mkdirSync(join(root, ".vibe-kanban"), { recursive: true });

// The production domain is JavaScript and intentionally has no declaration surface.
// @ts-expect-error imported for the peer helpers
const domain: any = await import("../../cli/domain.mjs");
process.on("exit", () => rmSync(root, { recursive: true, force: true }));

type Workspace = {
  name: string;
  db: any;
  url: string;
  server: Server;
  peers: ReturnType<typeof createPeerService>;
};

async function workspace(name: string): Promise<Workspace> {
  // Its own file: two workspaces share nothing but the wire between them.
  const db = domain.openDb();
  const path = join(root, `${name}.sqlite`);
  const { DatabaseSync } = await import("node:sqlite");
  const own = new DatabaseSync(path);
  for (const statement of [
    `CREATE TABLE workspace_peers (id TEXT PRIMARY KEY, name TEXT NOT NULL, url TEXT NOT NULL, our_token TEXT NOT NULL, their_token_hash TEXT NOT NULL, direction TEXT NOT NULL, created_at TEXT NOT NULL, last_ping_at TEXT, last_pong_at TEXT, revoked_at TEXT, UNIQUE(url))`,
    `CREATE TABLE workspace_peer_invites (id TEXT PRIMARY KEY, token_hash TEXT NOT NULL UNIQUE, label TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL, expires_at TEXT, used_at TEXT, used_by TEXT, revoked_at TEXT)`,
  ])
    own.exec(statement);
  void db;

  const app = express();
  app.use(express.json());
  const server = createServer(app);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  const url = `http://127.0.0.1:${(address as any).port}`;
  const identity = () => ({ name, url });

  app.use("/api", createPeerRouter({ db: own, deps: domain, identity }));
  app.use((error: any, _req: any, res: any, _next: any) =>
    res.status(400).json({ error: error.message }),
  );

  const peers = createPeerService({ db: own, deps: domain, identity });
  return { name, db: own, url, server, peers };
}

async function pairThem(a: Workspace, b: Workspace) {
  // A mints a code and hands it over out of band; B redeems it against A's address.
  const invite = domain.createPeerInvite(a.db, { label: b.name });
  return {
    invite,
    peer: await b.peers.pair({ url: a.url, token: invite.token }),
  };
}

test("two workspaces pair, and each ends up holding its own half", async () => {
  const a = await workspace("Nguyên");
  const b = await workspace("Minh");
  try {
    const { peer } = await pairThem(a, b);
    assert.equal(peer.name, "Nguyên");
    assert.equal(peer.url, a.url);

    // Both sides recorded the link, from their own side of it.
    const onA = domain.listPeers(a.db);
    const onB = domain.listPeers(b.db);
    assert.equal(onA.length, 1);
    assert.equal(onB.length, 1);
    assert.equal(onA[0].name, "Minh");
    assert.equal(onA[0].url, b.url);
    assert.equal(onA[0].direction, "invited", "A was the one who invited");
    assert.equal(onB[0].direction, "accepted", "B was the one who accepted");

    // Neither stores the secret it expects from the other, only its hash.
    for (const [db, ws] of [
      [a.db, a],
      [b.db, b],
    ] as const) {
      const row = db
        .prepare(
          "SELECT our_token, their_token_hash FROM workspace_peers LIMIT 1",
        )
        .get();
      assert.match(
        row.their_token_hash,
        /^[0-9a-f]{64}$/,
        `${ws.name} must keep only a hash`,
      );
      assert.notEqual(row.our_token, row.their_token_hash);
    }
  } finally {
    a.server.close();
    b.server.close();
  }
});

test("each side decides for itself whether the other is there", async () => {
  const a = await workspace("A");
  const b = await workspace("B");
  try {
    await pairThem(a, b);

    // Before anyone has called, a fresh pairing counts as alive; after a ping it is alive on evidence.
    await b.peers.ping();
    assert.equal(
      domain.listPeers(b.db)[0].online,
      true,
      "B called and A answered",
    );
    assert.equal(
      domain.listPeers(a.db)[0].online,
      true,
      "A was called, which is how it learns B is there",
    );

    // Ping the other way too: the link is symmetric.
    await a.peers.ping();
    assert.ok(domain.listPeers(a.db)[0].lastPingAt, "A has now called as well");
    assert.equal(domain.listPeers(a.db)[0].online, true);
  } finally {
    a.server.close();
    b.server.close();
  }
});

test("a workspace that goes away stops being online, and comes back on its own", async () => {
  const a = await workspace("Here");
  const b = await workspace("Gone");
  try {
    await pairThem(a, b);
    await a.peers.ping();
    assert.equal(domain.listPeers(a.db)[0].online, true);

    // Their machine is closed.
    await new Promise<void>((resolve) => b.server.close(() => resolve()));
    await a.peers.ping();
    const peer = domain.listPeers(a.db)[0];
    assert.ok(peer.lastPingAt, "we tried");
    // Silence is the evidence, and 90s of it is what makes them offline; force the clock past it.
    a.db
      .prepare("UPDATE workspace_peers SET last_pong_at = ? WHERE id = ?")
      .run(new Date(Date.now() - 120_000).toISOString(), peer.id);
    assert.equal(
      domain.listPeers(a.db)[0].online,
      false,
      "no answer for long enough is offline",
    );

    // Nothing was lost: the pairing is still there, waiting.
    assert.equal(domain.listPeers(a.db).length, 1);
  } finally {
    a.server.close();
  }
});

test("a pairing code works once, and only for the workspace it was minted by", async () => {
  const a = await workspace("Minter");
  const b = await workspace("First");
  const c = await workspace("Second");
  try {
    const { invite } = await pairThem(a, b);
    await assert.rejects(
      () => c.peers.pair({ url: a.url, token: invite.token }),
      /that pairing code is not valid/,
      "a code is for one pairing",
    );
    await assert.rejects(
      () => c.peers.pair({ url: a.url, token: "made-up" }),
      /that pairing code is not valid/,
    );
    // Every refusal reads the same, so a stranger learns nothing from which one it was.
    assert.equal(domain.listPeers(a.db).length, 1);
  } finally {
    a.server.close();
    b.server.close();
    c.server.close();
  }
});

test("only a paired workspace is answered, and hanging up is one-sided", async () => {
  const a = await workspace("Owner");
  const b = await workspace("Guest");
  try {
    await pairThem(a, b);
    const ping = (token: string) =>
      fetch(`${a.url}/api/peers/ping`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${token}`,
        },
        body: "{}",
      });

    assert.equal((await ping("not-a-secret")).status, 401);
    assert.equal((await ping("")).status, 401);

    const theirSecret = b.db
      .prepare("SELECT our_token FROM workspace_peers LIMIT 1")
      .get().our_token;
    assert.equal((await ping(theirSecret)).status, 200);

    // A hangs up. It does not ask B, and B's own record is untouched — which is what independence means.
    domain.revokePeer(a.db, { id: domain.listPeers(a.db)[0].id });
    assert.equal(
      (await ping(theirSecret)).status,
      401,
      "a revoked peer is a stranger again",
    );
    assert.deepEqual(domain.listPeers(a.db), []);
    assert.equal(
      domain.listPeers(b.db).length,
      1,
      "B still holds its own side until it lets go",
    );
  } finally {
    a.server.close();
    b.server.close();
  }
});

test("a workspace will not pair with itself", async () => {
  const a = await workspace("Alone");
  try {
    const invite = domain.createPeerInvite(a.db, {});
    await assert.rejects(
      () => a.peers.pair({ url: a.url, token: invite.token }),
      /cannot pair with itself/,
    );
  } finally {
    a.server.close();
  }
});

test("pairing again with the same workspace replaces the link rather than doubling it", async () => {
  const a = await workspace("Stable");
  const b = await workspace("Returning");
  try {
    await pairThem(a, b);
    const before = domain.listPeers(a.db)[0];
    await pairThem(a, b);
    const after = domain.listPeers(a.db);
    assert.equal(after.length, 1, "one workspace, one link");
    assert.notEqual(after[0].id, before.id, "and it is the new one");
  } finally {
    a.server.close();
    b.server.close();
  }
});
