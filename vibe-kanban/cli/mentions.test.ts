import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

const root = mkdtempSync(join(tmpdir(), "vk-mentions-"));
process.env.VIBE_KANBAN_WORKSPACE = root;
process.env.VIBE_KANBAN_DB = join(root, ".vibe-kanban", "test.sqlite");
mkdirSync(join(root, ".vibe-kanban"), { recursive: true });

const {
  createInvite,
  createTicket,
  findMentions,
  handoffTicket,
  listMentions,
  openDb,
  readMentions,
  recordMention,
  redeemInvite,
  resolveMention,
  revokeMember,
  commentTicket,
  useLiteralValues,
  // The production domain is JavaScript and intentionally has no declaration surface.
  // @ts-expect-error imported for the mention and handoff helpers
} = await import("./domain.mjs");

const db = openDb();
process.on("exit", () => rmSync(root, { recursive: true, force: true }));

const join_ = (name: string, role: "editor" | "viewer" = "editor") =>
  redeemInvite(db, {
    token: createInvite(db, { role }).token,
    displayName: name,
  });

const minh = join_("Minh");
const hoa = join_("Hoa Nguyen");
const ticket = createTicket(db, {
  title: "Mentions",
  type: "task",
  actor: "user",
});

test("an @name is matched against the people who are actually here", () => {
  assert.deepEqual(
    findMentions(db, "@Minh can you look at this?").map(
      (m: any) => m.displayName,
    ),
    ["Minh"],
  );
  // Case does not matter, and a name with a space is still one person.
  assert.deepEqual(
    findMentions(db, "asking @hoa nguyen about the empty state").map(
      (m: any) => m.displayName,
    ),
    ["Hoa Nguyen"],
  );
  // Two people in one sentence are two mentions; the same person twice is one.
  assert.equal(findMentions(db, "@Minh and @Hoa Nguyen, thoughts?").length, 2);
  assert.equal(findMentions(db, "@Minh @Minh @Minh").length, 1);
});

test("text that only looks like a mention is not one", () => {
  for (const text of [
    "no mention here",
    "email me at minh@example.com",
    "@Minhal is a different word",
    "@nobody",
    "",
  ]) {
    assert.deepEqual(
      findMentions(db, text),
      [],
      `"${text}" must not mention anyone`,
    );
  }
});

test("a mention is something waiting on one person, and only that person", () => {
  recordMention(db, {
    memberId: minh.id,
    kind: "mention",
    subjectType: "ticket",
    subjectId: String(ticket.id),
    text: "@Minh can you look at this?",
    createdBy: "Hoa Nguyen",
  });
  const inbox = listMentions(db, { memberId: minh.id });
  assert.equal(inbox.length, 1);
  assert.equal(inbox[0].kind, "mention");
  assert.equal(inbox[0].subjectId, String(ticket.id));
  assert.equal(inbox[0].readAt, null);
  assert.deepEqual(
    listMentions(db, { memberId: hoa.id }),
    [],
    "it is not in anyone else's inbox",
  );
});

test("handing a ticket over names who is waited on, and leaves the ticket alone", () => {
  const before = db
    .prepare("SELECT status FROM tickets WHERE id = ?")
    .get(ticket.id).status;
  const result = handoffTicket(db, {
    ticket_id: ticket.id,
    to: "hoa nguyen",
    note: "the design question is yours",
    actor: "Minh",
  });
  assert.equal(result.handedTo, "Hoa Nguyen");
  assert.equal(
    db.prepare("SELECT status FROM tickets WHERE id = ?").get(ticket.id).status,
    before,
    "a handoff says who is waited on, not what state the ticket is in",
  );
  const inbox = listMentions(db, { memberId: hoa.id });
  assert.equal(inbox[0].kind, "handoff");
  assert.match(inbox[0].text, /design question is yours/);
  // It is on the ticket's history too, so the handoff is not only a notification.
  const events = db
    .prepare(
      "SELECT type, payload FROM ticket_events WHERE ticket_id = ? AND type = 'ticket.handed_off'",
    )
    .all(ticket.id);
  assert.equal(events.length, 1);
  assert.equal(JSON.parse(events[0].payload).to, "Hoa Nguyen");
});

test("a handoff needs a real person and a real ticket", () => {
  assert.throws(
    () => handoffTicket(db, { ticket_id: ticket.id, to: "Nobody" }),
    /nobody here is called Nobody/,
  );
  assert.throws(
    () => handoffTicket(db, { ticket_id: ticket.id, to: "" }),
    /nobody here is called that/,
  );
  assert.throws(
    () => handoffTicket(db, { ticket_id: 99999, to: "Minh" }),
    /ticket not found/,
  );
  // A person who has left is no longer somewhere work can be sent.
  const leaving = join_("Leaving");
  revokeMember(db, { id: leaving.id });
  assert.throws(
    () => handoffTicket(db, { ticket_id: ticket.id, to: "Leaving" }),
    /nobody here is called/,
  );
});

test("an inbox is cleared by reading it and emptied by resolving", () => {
  assert.equal(readMentions(db, { memberId: hoa.id }).read, 1);
  assert.equal(listMentions(db, { memberId: hoa.id })[0].readAt !== null, true);
  assert.equal(
    readMentions(db, { memberId: hoa.id }).read,
    0,
    "reading twice reads nothing new",
  );

  const mine = listMentions(db, { memberId: minh.id })[0];
  assert.ok(resolveMention(db, { id: mine.id, memberId: minh.id }).resolvedAt);
  assert.deepEqual(
    listMentions(db, { memberId: minh.id }),
    [],
    "a resolved mention leaves the inbox",
  );
  assert.equal(
    listMentions(db, { memberId: minh.id, all: true }).length,
    1,
    "but it is still there",
  );
});

test("one person cannot clear another person's inbox", () => {
  const mention = recordMention(db, {
    memberId: minh.id,
    kind: "mention",
    subjectType: "ticket",
    subjectId: String(ticket.id),
    text: "yours",
    createdBy: "Hoa Nguyen",
  });
  assert.throws(
    () => resolveMention(db, { id: mention.id, memberId: hoa.id }),
    /not yours to clear/,
  );
  assert.equal(
    listMentions(db, { memberId: minh.id }).length,
    1,
    "it stays where it was",
  );
  assert.throws(
    () => resolveMention(db, { id: "made-up" }),
    /mention not found/,
  );
});

test("over HTTP an @ is text, not a file to read off this machine", () => {
  // The CLI expands `@file` for whoever is typing a command. A request body is written by whoever holds a browser,
  // so the server turns the convention off at startup: leaving it on let any signed-in person read a file into a
  // ticket, and made a comment that simply starts with a name fail with ENOENT.
  useLiteralValues();
  const secret = join(root, "secret.txt");
  writeFileSync(secret, "shhh");
  const commented = commentTicket(db, ticket.id, {
    comment: `@${secret}`,
    actor: "Minh",
  });
  assert.match(commented.user_comments, /@.*secret\.txt/);
  assert.doesNotMatch(
    commented.user_comments,
    /shhh/,
    "the file must not be read",
  );

  // And the ordinary case the bug was hiding: a comment that opens with someone's name.
  const named = commentTicket(db, ticket.id, {
    comment: "@Hoa Nguyen could you look at this?",
    actor: "Minh",
  });
  assert.match(named.user_comments, /@Hoa Nguyen could you look at this\?/);
});
