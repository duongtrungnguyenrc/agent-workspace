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
  // A real database with the real schema, one per workspace: two workspaces share nothing but the wire between
  // them, and what is being tested here is exactly how little that wire carries.
  process.env.VIBE_KANBAN_DB = join(root, `${name}.sqlite`);
  const own = domain.openDb();

  const app = express();
  app.use(express.json());
  const server = createServer(app);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  const url = `http://127.0.0.1:${(address as any).port}`;
  const identity = () => ({ name, url });
  const code = () => domain.workspaceCode(name);

  own
    .prepare(
      "INSERT INTO workspace_settings(key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
    )
    .run("workspace_self_url", url, new Date().toISOString());

  app.use(
    "/api",
    createPeerRouter({
      db: own,
      deps: domain,
      identity,
      code,
      state: () => ({ workspace: name, code: code(), progress: 0 }),
    }),
  );
  app.use((error: any, _req: any, res: any, _next: any) =>
    res.status(400).json({ error: error.message }),
  );

  const peers = createPeerService({
    db: own,
    deps: domain,
    identity,
    code,
    // What this side says about its own half; in production it comes off the ticket.
    state: () => ({ workspace: name, code: code(), progress: 0 }),
    // Nothing is announcing itself in a test, so a link falls back to the address it was given.
    resolve: () => null,
  });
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

test("an invitation reaches a workspace nobody has paired with, and grants it nothing", async () => {
  const host = await workspace("Asking");
  const guest = await workspace("Asked");
  try {
    const ticket = domain.createTicket(host.db, {
      title: "Cap the webhook retries",
      type: "task",
      kind: "chore",
    });
    // No pairing and no code pasted anywhere: one side saw the other on the network and pressed a button.
    await host.peers.ask({
      peerUrl: guest.url,
      peerName: "Asked",
      peerCode: domain.workspaceCode("Asked"),
      ticketId: ticket.id,
      title: ticket.title,
      part: "the retry path",
    });

    const waiting = domain.listCowork(guest.db);
    assert.equal(waiting.length, 1);
    assert.equal(waiting[0].direction, "received");
    assert.equal(waiting[0].part, "the retry path");
    assert.equal(waiting[0].remoteTicketId, ticket.id);
    assert.equal(waiting[0].ticketId, null, "nothing has been taken on yet");
    assert.match(waiting[0].joinCode, /^[A-Z2-9]{8}#/, "a code, not an address");

    // Arriving granted nothing: the two are still strangers, and no ticket has appeared on either board.
    assert.deepEqual(domain.listPeers(guest.db), []);
    assert.deepEqual(domain.listPeers(host.db), []);
    assert.equal(domain.listTickets(guest.db, {}).length, 0);
  } finally {
    shut(host, guest);
  }
});

test("taking an invitation on writes the ticket here, and opens no door there", async () => {
  const host = await workspace("Theirs");
  const guest = await workspace("Ours");
  try {
    const ticket = domain.createTicket(host.db, {
      title: "Cap the webhook retries",
      type: "task",
      kind: "chore",
      specification: "Stop retrying after five attempts.",
    });
    domain.createTicket(host.db, { title: "Nothing to do with them", type: "task" });
    await host.peers.ask({
      peerUrl: guest.url,
      peerName: "Ours",
      peerCode: domain.workspaceCode("Ours"),
      ticketId: ticket.id,
      title: ticket.title,
      part: "the retry path",
    });

    const invitation = domain.listCowork(guest.db)[0];
    const taken = await guest.peers.accept(invitation.id);

    // The work is now a ticket on THIS machine, in this machine's numbering, owned by it entirely.
    assert.equal(taken.ticket.title, "Cap the webhook retries");
    assert.equal(taken.ticket.specification, "Stop retrying after five attempts.");
    assert.equal(taken.ticket.source_type, "cowork");
    const ours = domain.listTickets(guest.db, {});
    assert.equal(ours.length, 1, "one ticket here — not their board");
    assert.equal(ours[0].id, taken.ticket.id);
    assert.equal(taken.cowork.ticketId, taken.ticket.id);
    assert.equal(taken.cowork.status, "accepted");
    assert.equal(taken.cowork.live, true, "both sides now hold a secret");

    // And on their side the link is live too, still pointing at their own ticket.
    const theirs = domain.listCowork(host.db)[0];
    assert.equal(theirs.status, "accepted");
    assert.equal(theirs.ticketId, ticket.id);

    // Nothing about membership happened: co-work is not a way into a workspace.
    assert.deepEqual(domain.listMembers(host.db).filter((m: any) => m.role !== "owner"), []);
    assert.deepEqual(domain.listInvites(host.db).filter((i: any) => i.active), []);
  } finally {
    shut(host, guest);
  }
});

test("what the two sides say reaches the other, and nothing else does", async () => {
  const host = await workspace("Alice");
  const guest = await workspace("Bob");
  try {
    const ticket = domain.createTicket(host.db, { title: "Share a context", type: "task" });
    await host.peers.ask({
      peerUrl: guest.url,
      peerName: "Bob",
      peerCode: domain.workspaceCode("Bob"),
      ticketId: ticket.id,
      title: ticket.title,
      part: "",
    });
    const theirs = domain.listCowork(guest.db)[0];
    await guest.peers.accept(theirs.id);
    const ours = domain.listCowork(host.db)[0];

    await host.peers.say({ id: ours.id, body: "I will take the parser", author: "Alice" });
    await guest.peers.say({ id: theirs.id, kind: "agent", body: "started working on it", author: "Bob's agent" });

    // Each side sees both halves of the conversation, and knows which half is whose.
    for (const [db, id, mine] of [
      [host.db, ours.id, "I will take the parser"],
      [guest.db, theirs.id, "started working on it"],
    ] as const) {
      const said = domain.listCoworkMessages(db, { coworkId: id });
      assert.equal(said.length, 2);
      assert.equal(said.filter((m: any) => m.origin === "ours").length, 1);
      assert.equal(said.filter((m: any) => m.origin === "theirs").length, 1);
      assert.equal(said.find((m: any) => m.origin === "ours").body, mine);
    }

    // The work divided, and where each side has got to, travel the same way.
    await host.peers.assign({ id: ours.id, part: "the empty states" });
    assert.equal(domain.coworkById(guest.db, theirs.id).part, "the empty states");
    await guest.peers.report({ id: theirs.id, status: "reviewing" });
    assert.equal(domain.coworkById(host.db, ours.id).status, "reviewing");
  } finally {
    shut(host, guest);
  }
});

test("a co-work secret opens that ticket's link and absolutely nothing else", async () => {
  const host = await workspace("Guarded");
  const guest = await workspace("Holder");
  try {
    const shared = domain.createTicket(host.db, { title: "Shared", type: "task" });
    const hidden = domain.createTicket(host.db, { title: "Not shared", type: "task" });
    await host.peers.ask({
      peerUrl: guest.url,
      peerName: "Holder",
      peerCode: domain.workspaceCode("Holder"),
      ticketId: shared.id,
      title: shared.title,
      part: "",
    });
    const invitation = domain.listCowork(guest.db)[0];
    await guest.peers.accept(invitation.id);

    const secret = guest.db
      .prepare("SELECT our_token FROM ticket_cowork WHERE id = ?")
      .get(invitation.id).our_token;
    const ask = (path: string) =>
      fetch(`${host.url}${path}`, {
        headers: { authorization: `Bearer ${secret}` },
      });

    // What it opens: this one ticket, as a message about the work.
    const allowed = await ask("/api/cowork/ticket");
    assert.equal(allowed.status, 200);
    const body = await allowed.json();
    assert.equal(body.ticket.id, shared.id);
    assert.equal(body.ticket.title, "Shared");

    // What it does not open: anything else at all. There is no route it reaches.
    for (const path of [
      "/api/tickets",
      `/api/tickets/${hidden.id}`,
      "/api/members",
      "/api/peers",
    ]) {
      const refused = await ask(path);
      assert.equal(refused.status, 404, `${path} must not exist to a co-worker`);
    }

    // And a secret from nowhere opens not even the one link.
    const stranger = await fetch(`${host.url}/api/cowork/ticket`, {
      headers: { authorization: "Bearer made-up" },
    });
    assert.equal(stranger.status, 401);
  } finally {
    shut(host, guest);
  }
});

test("a link says whether the other side is still there, and can be offered again when it is not", async () => {
  const host = await workspace("Patient");
  const guest = await workspace("Absent");
  try {
    const ticket = domain.createTicket(host.db, { title: "Keep in touch", type: "task" });
    const ask = () =>
      host.peers.ask({
        peerUrl: guest.url,
        peerName: "Absent",
        peerCode: domain.workspaceCode("Absent"),
        ticketId: ticket.id,
        title: ticket.title,
        part: "",
      });

    // An invitation that is never taken up leaves the link not live — and asking again is simply allowed,
    // because the usual reason to ask again is that the first one was missed.
    await ask();
    assert.equal(domain.listCowork(host.db)[0].live, false);
    await ask();
    assert.equal(domain.listCowork(host.db).length, 1, "one link, not two");

    const invitation = domain.listCowork(guest.db)[0];
    await guest.peers.accept(invitation.id);
    assert.equal(domain.listCowork(host.db)[0].live, true);

    // Asking again now must not cut the working link: the secret they are using has to keep working.
    const secret = guest.db
      .prepare("SELECT our_token FROM ticket_cowork WHERE id = ?")
      .get(invitation.id).our_token;
    await ask();
    const stillWorks = await fetch(`${host.url}/api/cowork/ping`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${secret}` },
      body: "{}",
    });
    assert.equal(stillWorks.status, 200, "asking again must not lock them out");

    // A round of "are you still on this?" is what keeps it looking alive.
    await host.peers.sweepCowork();
    assert.equal(domain.listCowork(host.db)[0].online, true);
    assert.ok(domain.listCowork(host.db)[0].lastPongAt, "they answered");

    // Their machine goes away. Nothing is revoked — it simply stops claiming to be live.
    guest.server.closeAllConnections();
    await new Promise<void>((resolve) => guest.server.close(() => resolve()));
    await host.peers.sweepCowork();
    host.db
      .prepare("UPDATE ticket_cowork SET last_pong_at = ?, last_sync_at = ?, updated_at = ?")
      .run(
        new Date(Date.now() - 120_000).toISOString(),
        new Date(Date.now() - 120_000).toISOString(),
        new Date(Date.now() - 120_000).toISOString(),
      );
    const quiet = domain.listCowork(host.db)[0];
    assert.equal(quiet.online, false, "silence is what decides");
    assert.equal(quiet.live, true, "but the link is still there");

    // Waiting is one answer. Starting over is the other, and it clears the way for a fresh invitation.
    domain.dropCowork(host.db, { id: quiet.id });
    assert.deepEqual(domain.listCowork(host.db), []);
    assert.equal(
      domain.listTickets(host.db, {}).length,
      1,
      "the ticket is this workspace's own and is not touched by letting go",
    );
  } finally {
    shut(host);
  }
});

test("the work divided, and how far each side is along, reach the other machine", async () => {
  const host = await workspace("Dividing");
  const guest = await workspace("Doing");
  try {
    const ticket = domain.createTicket(host.db, { title: "Split this", type: "task" });
    await host.peers.ask({
      peerUrl: guest.url,
      peerName: "Doing",
      peerCode: domain.workspaceCode("Doing"),
      ticketId: ticket.id,
      title: ticket.title,
      part: "",
    });
    const theirs = domain.listCowork(guest.db)[0];
    await guest.peers.accept(theirs.id);
    const ours = domain.listCowork(host.db)[0];

    // Each side writes down what it is taking on, by its own code.
    domain.saveCoworkPart(host.db, {
      coworkId: ours.id,
      ownerCode: domain.workspaceCode("Dividing"),
      title: "the retry path",
      status: "doing",
      progress: 40,
    });
    domain.saveCoworkPart(guest.db, {
      coworkId: theirs.id,
      ownerCode: domain.workspaceCode("Doing"),
      title: "the empty states",
      status: "todo",
    });

    // One exchange and both hold the whole list — neither side being in charge of it.
    await host.peers.syncPlan(ours.id);
    for (const [db, id] of [
      [host.db, ours.id],
      [guest.db, theirs.id],
    ] as const) {
      const parts = domain.listCoworkParts(db, { coworkId: id });
      assert.equal(parts.length, 2, "both parts, on both machines");
      assert.deepEqual(
        parts.map((part: any) => part.title).sort(),
        ["the empty states", "the retry path"],
      );
      // An item says whose it is by workspace code, which means the same thing on either machine.
      assert.equal(
        parts.find((part: any) => part.title === "the retry path").ownerCode,
        domain.workspaceCode("Dividing"),
      );
    }

    // And each side learns what the other says about itself, without being able to look.
    assert.equal(
      domain.coworkById(guest.db, theirs.id).theirState.workspace,
      "Dividing",
    );
    assert.equal(
      domain.coworkById(host.db, ours.id).theirState.workspace,
      "Doing",
    );

    // Editing the same part on both sides converges on the newer clock rather than on whoever spoke last.
    const older = new Date(Date.now() - 60_000).toISOString();
    const partId = domain.listCoworkParts(host.db, { coworkId: ours.id })[0].id;
    domain.saveCoworkPart(guest.db, {
      id: partId,
      coworkId: theirs.id,
      ownerCode: domain.workspaceCode("Dividing"),
      title: "stale edit",
      updatedAt: older,
    });
    await host.peers.syncPlan(ours.id);
    assert.notEqual(
      domain.listCoworkParts(host.db, { coworkId: ours.id }).find(
        (part: any) => part.id === partId,
      ).title,
      "stale edit",
      "an older edit does not overwrite a newer one",
    );
  } finally {
    shut(host, guest);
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
