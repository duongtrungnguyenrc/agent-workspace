import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

const root = mkdtempSync(join(tmpdir(), "vk-cowork-"));
process.env.VIBE_KANBAN_WORKSPACE = root;
process.env.VIBE_KANBAN_DB = join(root, ".vibe-kanban", "vk.sqlite");
mkdirSync(join(root, ".vibe-kanban"), { recursive: true });
// @ts-expect-error imported for the co-work helpers
const domain: any = await import("./domain.mjs");
process.on("exit", () => rmSync(root, { recursive: true, force: true }));

/**
 * A ticket with one co-work link on it, as the far side records an invitation that was taken up.
 *
 * A different remote number each time: an invitation is deduped by which of their tickets it is about, so two
 * tests sharing one would share a link and, with it, each other's plan revisions.
 */
let remoteTicket = 0;
function shared(db: any, title = "Split this") {
  const ticket = domain.createTicket(db, { title, type: "task" });
  const link = domain.recordCoworkReceived(db, {
    peerUrl: "http://127.0.0.1:9999",
    peerName: "vk-bob",
    peerCode: "DDSXLYYH",
    remoteTicketId: (remoteTicket += 1),
    title,
    invite: "DDSXLYYH#secret",
  });
  db.prepare(
    "UPDATE ticket_cowork SET ticket_id = ?, our_token = 'a', their_token_hash = 'b', last_pong_at = ? WHERE id = ?",
  ).run(ticket.id, new Date().toISOString(), link.id);
  return { ticket, coworkId: link.id };
}

test("a part can wait on another, and a plan that waits on itself is refused", () => {
  const db = domain.openDb();
  const { coworkId } = shared(db, "Dependencies");
  const first = domain.saveCoworkPart(db, {
    coworkId,
    ownerCode: "DDSXLYYH",
    title: "the parser",
  });
  const second = domain.saveCoworkPart(db, {
    coworkId,
    ownerCode: "JF4XYWDB",
    title: "the caller",
    dependsOn: [first.id],
  });
  assert.deepEqual(second.dependsOn, [first.id]);

  // Nothing could start, and nothing would say so — which is why it is refused rather than discovered.
  assert.throws(
    () =>
      domain.saveCoworkPart(db, {
        id: first.id,
        coworkId,
        ownerCode: "DDSXLYYH",
        title: "the parser",
        dependsOn: [second.id],
      }),
    /wait on each other/,
  );
  // And it left nothing behind: a refused edit that half-applied is worse than one that is allowed, because the
  // command says it failed while the plan quietly says otherwise.
  assert.deepEqual(
    domain.listCoworkParts(db, { coworkId }).find((part) => part.id === first.id)
      .dependsOn,
    [],
  );
  // A part cannot wait on itself either, whatever is asked for.
  assert.deepEqual(
    domain.saveCoworkPart(db, {
      id: first.id,
      coworkId,
      ownerCode: "DDSXLYYH",
      title: "the parser",
      dependsOn: [first.id],
    }).dependsOn,
    [],
  );
});

test("what a part is still waiting on is whatever has not finished", () => {
  const db = domain.openDb();
  const { coworkId } = shared(db, "Unmet");
  const a = domain.saveCoworkPart(db, { coworkId, ownerCode: "DDSXLYYH", title: "one" });
  const b = domain.saveCoworkPart(db, { coworkId, ownerCode: "DDSXLYYH", title: "two" });
  const mine = domain.saveCoworkPart(db, {
    coworkId,
    ownerCode: "JF4XYWDB",
    title: "after both",
    dependsOn: [a.id, b.id],
  });
  assert.equal(domain.unmetDependencies(db, { coworkId, id: mine.id }).length, 2);
  domain.saveCoworkPart(db, { id: a.id, coworkId, ownerCode: "DDSXLYYH", title: "one", status: "done" });
  assert.deepEqual(
    domain.unmetDependencies(db, { coworkId, id: mine.id }).map((part) => part.title),
    ["two"],
  );
});

test("dropping a part somebody waits on is refused, and forcing it frees them", () => {
  const db = domain.openDb();
  const { coworkId } = shared(db, "Dropping");
  const needed = domain.saveCoworkPart(db, { coworkId, ownerCode: "DDSXLYYH", title: "needed" });
  const waiter = domain.saveCoworkPart(db, {
    coworkId,
    ownerCode: "JF4XYWDB",
    title: "waiter",
    dependsOn: [needed.id],
  });
  assert.throws(
    () => domain.deleteCoworkPart(db, { id: needed.id }),
    /still waits on this/,
  );
  domain.deleteCoworkPart(db, { id: needed.id, force: true });
  const left = domain.listCoworkParts(db, { coworkId }).find((p) => p.id === waiter.id);
  assert.deepEqual(left.dependsOn, [], "an orphan is worse than a freed part");
});

test("editing the plan makes it a different plan, and old approvals stop counting", () => {
  const db = domain.openDb();
  const { coworkId } = shared(db, "Revisions");
  assert.equal(domain.coworkById(db, coworkId).planRevision, 0);
  assert.throws(() => domain.approveCoworkPlan(db, { id: coworkId }), /no published plan/);

  domain.bumpCoworkRevision(db, { id: coworkId });
  assert.equal(domain.coworkById(db, coworkId).planRevision, 1);
  domain.approveCoworkPlan(db, { id: coworkId, revision: 1 });
  assert.equal(domain.coworkById(db, coworkId).approvedRevision, 1);

  // The whole value of "everybody approved" is that it is about something.
  domain.bumpCoworkRevision(db, { id: coworkId });
  assert.equal(domain.coworkById(db, coworkId).approvedRevision, 0);
  assert.throws(
    () => domain.approveCoworkPlan(db, { id: coworkId, revision: 1 }),
    /the plan is now at 2/,
  );
});

test("a wait ends when what it waits for lands", () => {
  const db = domain.openDb();
  const { ticket, coworkId } = shared(db, "Waiting");
  const theirs = domain.saveCoworkPart(db, { coworkId, ownerCode: "DDSXLYYH", title: "the parser" });
  const wait = domain.openCoworkWait(db, {
    ticketId: ticket.id,
    coworkId,
    kind: "part",
    waitingOn: [theirs.id],
  });
  assert.deepEqual(domain.settleCoworkWaits(db, { ticketId: ticket.id, selfCode: "JF4XYWDB" }), []);

  domain.saveCoworkPart(db, {
    id: theirs.id,
    coworkId,
    ownerCode: "DDSXLYYH",
    title: "the parser",
    status: "done",
  });
  const [settled] = domain.settleCoworkWaits(db, { ticketId: ticket.id, selfCode: "JF4XYWDB" });
  assert.equal(settled.status, "ready");
  assert.match(settled.reason, /the parser/);
  assert.equal(domain.closeCoworkWait(db, { id: wait.id, status: "ready" }).status, "ready");
  // Closing twice is not an error and not a second wake.
  assert.equal(domain.closeCoworkWait(db, { id: wait.id, status: "ready" }), null);
});

test("a wait always ends, including when it ends badly", () => {
  const db = domain.openDb();
  const { ticket, coworkId } = shared(db, "Bad news");
  const theirs = domain.saveCoworkPart(db, { coworkId, ownerCode: "DDSXLYYH", title: "never finished" });

  // A deadline reached is an answer, not a hang.
  domain.openCoworkWait(db, {
    ticketId: ticket.id,
    coworkId,
    kind: "part",
    waitingOn: [theirs.id],
    timeoutMs: -1,
  });
  const [late] = domain.settleCoworkWaits(db, { ticketId: ticket.id, selfCode: "JF4XYWDB" });
  assert.equal(late.status, "failed");
  assert.match(late.reason, /nothing moved/);
  domain.closeCoworkWait(db, { id: late.wait.id, status: "failed", reason: late.reason });

  // So is the thing you were waiting for being deleted.
  const orphan = domain.openCoworkWait(db, {
    ticketId: ticket.id,
    coworkId,
    kind: "part",
    waitingOn: ["a-part-that-is-gone"],
  });
  const [gone] = domain.settleCoworkWaits(db, { ticketId: ticket.id, selfCode: "JF4XYWDB" });
  assert.equal(gone.wait.id, orphan.id);
  assert.equal(gone.status, "failed");
  assert.match(gone.reason, /removed from the plan/);
});

test("an approval wait ends when everybody has agreed to that revision", () => {
  const db = domain.openDb();
  const { ticket, coworkId } = shared(db, "Approvals");
  domain.bumpCoworkRevision(db, { id: coworkId });
  domain.openCoworkWait(db, {
    ticketId: ticket.id,
    kind: "approval",
    waitingOn: ["1"],
  });
  assert.deepEqual(domain.settleCoworkWaits(db, { ticketId: ticket.id }), []);
  domain.approveCoworkPlan(db, { id: coworkId, revision: 1 });
  const [settled] = domain.settleCoworkWaits(db, { ticketId: ticket.id });
  assert.equal(settled.status, "ready");
  assert.match(settled.reason, /vk-bob approved revision 1/);
});

test("a merge keeps every field a part has, including what it waits on", () => {
  const db = domain.openDb();
  const { coworkId } = shared(db, "Merging");
  const first = domain.saveCoworkPart(db, {
    coworkId,
    ownerCode: "DDSXLYYH",
    title: "the parser",
  });
  const second = domain.saveCoworkPart(db, {
    coworkId,
    ownerCode: "JF4XYWDB",
    title: "the caller",
    dependsOn: [first.id],
  });

  // Their copy coming back, at the same clock — which is what an exchange looks like a second later.
  domain.mergeCoworkParts(db, {
    coworkId,
    parts: domain.listCoworkParts(db, { coworkId }),
  });
  assert.deepEqual(
    domain.listCoworkParts(db, { coworkId }).find((p: any) => p.id === second.id)
      .dependsOn,
    [first.id],
    "a merge that drops a field strips it from the original too",
  );
});
