import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

// The workspace root and the database path are read once, when the domain module is first imported.
const root = mkdtempSync(join(tmpdir(), "vk-members-"));
process.env.VIBE_KANBAN_WORKSPACE = root;
process.env.VIBE_KANBAN_DB = join(root, ".vibe-kanban", "test.sqlite");
mkdirSync(join(root, ".vibe-kanban"), { recursive: true });

const {
  createTicket,
  ticketScope,
  memberTicketScope,
  listMentions,
  createInvite,
  listInvites,
  listMembers,
  memberById,
  openDb,
  ownerMember,
  redeemInvite,
  renameMember,
  revokeInvite,
  revokeMember,
  touchMember,
  // The production domain is JavaScript and intentionally has no declaration surface.
  // @ts-expect-error imported for the member and invite helpers
} = await import("./domain.mjs");

const db = openDb();
process.on("exit", () => rmSync(root, { recursive: true, force: true }));

test("an invite hands back its token exactly once", () => {
  const invite = createInvite(db, { role: "editor", label: "Minh" });
  assert.equal(invite.role, "editor");
  assert.equal(invite.active, true);
  assert.equal(invite.uses, 0);
  assert.match(invite.token, /^[A-Za-z0-9_-]{43}$/);
  // Everything that reads invites back leaves the token out, because it was never stored.
  const listed = listInvites(db).find((item: any) => item.id === invite.id);
  assert.equal(listed.token, undefined);
  assert.equal(listed.label, "Minh");
});

test("an invite role must be one a stranger may hold", () => {
  assert.throws(
    () => createInvite(db, { role: "owner" }),
    /invite role must be one of/,
  );
  assert.throws(
    () => createInvite(db, { role: "admin" }),
    /invite role must be one of/,
  );
  assert.throws(
    () => createInvite(db, { role: "editor", expires: "soon" }),
    /7d, 12h, or 30m/,
  );
  assert.throws(
    () => createInvite(db, { role: "editor", max_uses: 0 }),
    /between 1 and 1000/,
  );
});

test("redeeming a link turns it into a person with the invited role", () => {
  const invite = createInvite(db, { role: "viewer", label: "design review" });
  const member = redeemInvite(db, {
    token: invite.token,
    displayName: "  Hoa   Nguyen ",
  });
  assert.equal(member.displayName, "Hoa Nguyen");
  assert.equal(member.role, "viewer");
  assert.equal(member.inviteId, invite.id);
  assert.ok(member.color);
  assert.equal(
    listInvites(db).find((item: any) => item.id === invite.id).uses,
    1,
  );
  assert.ok(listMembers(db).some((item: any) => item.id === member.id));
});

test("a display name has to be something that can sit next to an action", () => {
  const invite = createInvite(db, { role: "viewer" });
  assert.throws(
    () => redeemInvite(db, { token: invite.token, displayName: "  " }),
    /display name is required/,
  );
  assert.throws(
    () =>
      redeemInvite(db, { token: invite.token, displayName: "x".repeat(41) }),
    /40 characters/,
  );
  assert.throws(
    () =>
      redeemInvite(db, {
        token: invite.token,
        displayName: "<script>alert(1)</script>",
      }),
    /angle brackets/,
  );
  assert.throws(
    () =>
      redeemInvite(db, { token: invite.token, displayName: "bad\u0007name" }),
    /control characters/,
  );
  // A pasted newline or tab is an accident, not an attack: it collapses to a space rather than being refused.
  assert.equal(
    redeemInvite(db, { token: invite.token, displayName: "Line\nBreak" })
      .displayName,
    "Line Break",
  );
});

test("every rejected invite reads the same, whatever was wrong with it", () => {
  const expired = createInvite(db, { role: "viewer", expires: "30m" });
  db.prepare("UPDATE workspace_invites SET expires_at = ? WHERE id = ?").run(
    new Date(Date.now() - 1000).toISOString(),
    expired.id,
  );
  const revoked = createInvite(db, { role: "viewer" });
  revokeInvite(db, { id: revoked.id });
  const usedUp = createInvite(db, { role: "viewer", max_uses: 1 });
  redeemInvite(db, { token: usedUp.token, displayName: "First" });

  for (const token of [
    expired.token,
    revoked.token,
    usedUp.token,
    "not-a-real-token",
    "",
  ]) {
    assert.throws(
      () => redeemInvite(db, { token, displayName: "Someone" }),
      /that invite is not valid/,
    );
  }
});

test("a link with a seat limit stops at the limit", () => {
  const invite = createInvite(db, { role: "editor", max_uses: 2 });
  redeemInvite(db, { token: invite.token, displayName: "One" });
  redeemInvite(db, { token: invite.token, displayName: "Two" });
  assert.throws(
    () => redeemInvite(db, { token: invite.token, displayName: "Three" }),
    /that invite is not valid/,
  );
  assert.equal(
    listInvites(db).find((item: any) => item.id === invite.id).active,
    false,
  );
});

test("the owner exists once, is created on demand, and cannot be revoked", () => {
  const owner = ownerMember(db);
  assert.equal(owner.role, "owner");
  assert.equal(
    ownerMember(db).id,
    owner.id,
    "asking twice must not create a second owner",
  );
  assert.equal(
    listMembers(db).filter((item: any) => item.role === "owner").length,
    1,
  );
  assert.throws(
    () => revokeMember(db, { id: owner.id }),
    /owner cannot be revoked/,
  );
});

test("revoking a person ends their sessions but keeps their name on what they did", () => {
  const invite = createInvite(db, { role: "editor" });
  const member = redeemInvite(db, {
    token: invite.token,
    displayName: "Leaving",
  });
  const at = new Date().toISOString();
  for (const id of ["session-a", "session-b"]) {
    db.prepare(
      "INSERT INTO gateway_auth_sessions(id, token_hash, created_at, expires_at, last_seen_at, member_id) VALUES (?, ?, ?, ?, ?, ?)",
    ).run(
      id,
      `hash-${id}`,
      at,
      new Date(Date.now() + 3_600_000).toISOString(),
      at,
      member.id,
    );
  }

  const result = revokeMember(db, { id: member.id });
  assert.equal(result.revoked, true);
  assert.equal(
    result.sessions,
    2,
    "both of their browser sessions must be revoked",
  );
  assert.equal(
    db
      .prepare(
        "SELECT COUNT(*) AS open FROM gateway_auth_sessions WHERE member_id = ? AND revoked_at IS NULL",
      )
      .get(member.id).open,
    0,
  );
  // Still resolvable, so an approval they signed last week still shows who signed it.
  assert.equal(memberById(db, member.id).displayName, "Leaving");
  assert.equal(
    listMembers(db).some((item: any) => item.id === member.id),
    false,
  );
  assert.equal(
    listMembers(db, { includeRevoked: true }).some(
      (item: any) => item.id === member.id,
    ),
    true,
  );
  assert.deepEqual(revokeMember(db, { id: member.id }), {
    revoked: false,
    id: member.id,
    reason: "already revoked",
  });
});

test("a person can be renamed, and only while they are still here", () => {
  const invite = createInvite(db, { role: "editor" });
  const member = redeemInvite(db, { token: invite.token, displayName: "Typo" });
  assert.equal(
    renameMember(db, { id: member.id, name: "Correct" }).displayName,
    "Correct",
  );
  revokeMember(db, { id: member.id });
  assert.throws(
    () => renameMember(db, { id: member.id, name: "Again" }),
    /member not found/,
  );
  assert.throws(
    () => renameMember(db, { id: "nobody", name: "Ghost" }),
    /member not found/,
  );
});

test("last seen moves when a person is active", () => {
  const invite = createInvite(db, { role: "viewer" });
  const member = redeemInvite(db, {
    token: invite.token,
    displayName: "Active",
  });
  db.prepare("UPDATE workspace_members SET last_seen_at = ? WHERE id = ?").run(
    "2020-01-01T00:00:00.000Z",
    member.id,
  );
  touchMember(db, member.id);
  assert.notEqual(
    memberById(db, member.id).lastSeenAt,
    "2020-01-01T00:00:00.000Z",
  );
});

test("an invite can be about a ticket, and joining lands there with it waiting", () => {
  const ticket = createTicket(db, {
    title: "Retry policy",
    type: "task",
    actor: "user",
  });
  const invite = createInvite(db, { role: "editor", ticket_id: ticket.id });
  assert.equal(invite.ticketId, ticket.id);

  const member = redeemInvite(db, {
    token: invite.token,
    displayName: "Invited",
  });
  assert.equal(member.role, "editor");
  assert.equal(member.landing, `/tickets/${ticket.id}`);

  // The ticket is in their inbox, so it is not only where they land but what they were asked about.
  const inbox = listMentions(db, { memberId: member.id });
  assert.equal(inbox.length, 1);
  assert.equal(inbox[0].kind, "handoff");
  assert.equal(inbox[0].subjectId, String(ticket.id));
});

test("an invite about nothing in particular still lands on the board", () => {
  const invite = createInvite(db, { role: "viewer" });
  assert.equal(invite.ticketId, null);
  const member = redeemInvite(db, {
    token: invite.token,
    displayName: "Browsing",
  });
  assert.equal(member.landing, "/");
  assert.deepEqual(listMentions(db, { memberId: member.id }), []);
});

test("an invite cannot be about a ticket that does not exist", () => {
  assert.throws(
    () => createInvite(db, { role: "editor", ticket_id: 99999 }),
    /ticket not found/,
  );
  assert.throws(
    () => createInvite(db, { role: "editor", ticket_id: "abc" }),
    /whole number/,
  );
  assert.throws(
    () => createInvite(db, { role: "editor", ticket_id: 0 }),
    /whole number/,
  );
});

test("a ticket scope is that ticket and everything under it", () => {
  const group = createTicket(db, {
    title: "Group",
    type: "group",
    actor: "user",
  });
  const feature = createTicket(db, {
    title: "Feature",
    type: "feature",
    parent_id: group.id,
    actor: "user",
  });
  const taskA = createTicket(db, {
    title: "Task A",
    type: "task",
    parent_id: feature.id,
    actor: "user",
  });
  const taskB = createTicket(db, {
    title: "Task B",
    type: "task",
    parent_id: feature.id,
    actor: "user",
  });
  const elsewhere = createTicket(db, {
    title: "Elsewhere",
    type: "task",
    actor: "user",
  });

  // Sharing a feature has to share the work under it, or it shares nothing anyone can open.
  const scope = ticketScope(db, feature.id);
  assert.deepEqual(
    [...scope].sort((a: number, b: number) => a - b),
    [feature.id, taskA.id, taskB.id],
  );
  assert.equal(
    scope.has(group.id),
    false,
    "upwards is not included: the parent is not theirs",
  );
  assert.equal(scope.has(elsewhere.id), false);

  // The group above it reaches everything below.
  assert.equal(ticketScope(db, group.id).size, 4);
  assert.deepEqual(
    ticketScope(db, 99999),
    new Set([99999]),
    "a ticket with no children is just itself",
  );
  assert.deepEqual(ticketScope(db, 0), new Set());
});

test("a member is scoped by the invite that let them in", () => {
  const parent = createTicket(db, {
    title: "Scope group",
    type: "group",
    actor: "user",
  });
  const feature = createTicket(db, {
    title: "Scoped feature",
    type: "feature",
    parent_id: parent.id,
    actor: "user",
  });
  const task = createTicket(db, {
    title: "Under it",
    type: "task",
    parent_id: feature.id,
    actor: "user",
  });

  const scoped = redeemInvite(db, {
    token: createInvite(db, {
      role: "editor",
      scope: "ticket",
      ticket_id: feature.id,
    }).token,
    displayName: "Scoped",
  });
  assert.equal(scoped.scopeTicketId, feature.id);
  const theirs = memberTicketScope(db, scoped);
  assert.equal(theirs.has(feature.id), true);
  assert.equal(theirs.has(task.id), true, "the work under it comes with it");

  // An invite to the workspace is not scoped, even when it lands on a ticket.
  const whole = redeemInvite(db, {
    token: createInvite(db, { role: "editor", ticket_id: feature.id }).token,
    displayName: "Whole",
  });
  assert.equal(whole.scopeTicketId, null);
  assert.equal(memberTicketScope(db, whole), null, "null means everything");
  assert.equal(
    whole.landing,
    `/tickets/${feature.id}`,
    "it still lands where it was made",
  );
});

test("a scope has to say which ticket it is about", () => {
  assert.throws(
    () => createInvite(db, { role: "editor", scope: "ticket" }),
    /needs --ticket/,
  );
  assert.throws(
    () => createInvite(db, { role: "editor", scope: "everything" }),
    /scope must be one of/,
  );
});
