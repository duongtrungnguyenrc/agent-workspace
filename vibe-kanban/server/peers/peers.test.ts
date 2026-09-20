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
    `CREATE TABLE workspace_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at TEXT NOT NULL)`,
    `CREATE TABLE ticket_cowork (id TEXT PRIMARY KEY, ticket_id INTEGER NOT NULL, peer_url TEXT NOT NULL, peer_name TEXT NOT NULL, direction TEXT NOT NULL, status TEXT NOT NULL, part TEXT NOT NULL DEFAULT '', remote_ticket_id INTEGER, invite_url TEXT NOT NULL DEFAULT '', title TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL, updated_at TEXT NOT NULL, UNIQUE(ticket_id, peer_url, direction))`,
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

  // A pairing code carries the address this workspace answers on, which it reads from its own settings.
  own
    .prepare("INSERT INTO workspace_settings(key, value, updated_at) VALUES (?, ?, ?)")
    .run("workspace_self_url", url, new Date().toISOString());
  app.use("/api", createPeerRouter({ db: own, deps: domain, identity }));
  app.use((error: any, _req: any, res: any, _next: any) =>
    res.status(400).json({ error: error.message }),
  );

  const peers = createPeerService({ db: own, deps: domain, identity });
  return { name, db: own, url, server, peers };
}

/**
 * Letting go of a workspace.
 *
 * `close()` releases the listening socket but waits on every connection still open, and a workspace that has been
 * called by another leaves a keep-alive socket behind — so closing alone leaves the handle, and the process, alive.
 */
function shut(...list: Workspace[]) {
  for (const item of list) {
    item.server.closeAllConnections();
    item.server.close();
  }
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
    shut(a, b);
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
    shut(a, b);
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
    b.server.closeAllConnections();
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
    shut(a);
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
    shut(a, b, c);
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
    shut(a, b);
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
    shut(a);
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
    shut(a, b);
  }
});

test("an invitation reaches a workspace nobody has paired with", async () => {
  const host = await workspace("Asking");
  const guest = await workspace("Asked");
  try {
    // No pairing, no code pasted anywhere: one side saw the other on the network and pressed a button.
    const response = await fetch(`${guest.url}/api/peers/cowork-request`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        from: "Asking",
        url: host.url,
        ticketId: 7,
        title: "Cap the webhook retries",
        part: "the retry path",
        code: "ABCD2345#a-secret",
      }),
    });
    assert.equal(response.status, 201);

    const waiting = domain.listCowork(guest.db);
    assert.equal(waiting.length, 1);
    assert.equal(waiting[0].direction, "received");
    assert.equal(waiting[0].peerName, "Asking");
    assert.equal(waiting[0].part, "the retry path");
    assert.equal(waiting[0].remoteTicketId, 7);
    // What arrived names a workspace, not a place: that is what survives their laptop moving.
    assert.equal(waiting[0].inviteUrl, "ABCD2345#a-secret");

    // And it granted nothing by arriving — the two are still strangers to each other.
    assert.deepEqual(domain.listPeers(guest.db), []);
    assert.deepEqual(domain.listPeers(host.db), []);
  } finally {
    shut(host, guest);
  }
});

test("an invitation with no workspace behind it is refused", async () => {
  const guest = await workspace("Careful");
  try {
    for (const body of [{ from: "", code: "ABCD2345#x" }, { from: "A" }]) {
      const response = await fetch(`${guest.url}/api/peers/cowork-request`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      assert.equal(response.status, 400);
    }
    assert.deepEqual(domain.listCowork(guest.db), []);
  } finally {
    shut(guest);
  }
});

test("a workspace code is the same every time, and says nothing about where the workspace is", () => {
  const code = domain.workspaceCode("instance-one");
  assert.match(code, /^[A-Z2-9]{8}$/);
  assert.equal(code, domain.workspaceCode("instance-one"), "stable");
  assert.notEqual(code, domain.workspaceCode("instance-two"));
  // Nothing a person can misread aloud or mistype from a whiteboard.
  assert.equal(/[01OIL]/.test(code), false);
});

test("a join code separates the workspace it names from the secret it carries", () => {
  assert.deepEqual(domain.parseJoinCode("ABCD2345#s3cret"), {
    code: "ABCD2345",
    url: null,
    token: "s3cret",
  });
  // Lowercase and punctuation are how somebody types it, not how it is stored.
  assert.equal(domain.parseJoinCode("abcd-2345#s3cret").code, "ABCD2345");
  // An address still works, because invitations made before codes existed carry one.
  assert.deepEqual(domain.parseJoinCode("http://192.168.1.4:8765#s3cret"), {
    code: null,
    url: "http://192.168.1.4:8765",
    token: "s3cret",
  });
  // A bare secret names no workspace at all, and must not be read as one.
  assert.equal(domain.parseJoinCode("just-a-token").code, null);
  assert.equal(domain.parseJoinCode("just-a-token").token, "just-a-token");
});
