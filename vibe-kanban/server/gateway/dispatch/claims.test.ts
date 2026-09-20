import assert from "node:assert/strict";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";
import { CLAIM_IDLE_MS, createClaimService } from "./claims.ts";

const PEOPLE: Record<
  string,
  { id: string; displayName: string; role: string }
> = {
  owner: { id: "owner", displayName: "Owner", role: "owner" },
  minh: { id: "minh", displayName: "Minh", role: "editor" },
  hoa: { id: "hoa", displayName: "Hoa", role: "editor" },
  linh: { id: "linh", displayName: "Linh", role: "viewer" },
};

function setup() {
  const db = new DatabaseSync(":memory:");
  db.exec(`CREATE TABLE gateway_session_claims (
    session_id TEXT PRIMARY KEY,
    member_id TEXT NOT NULL,
    claimed_at TEXT NOT NULL,
    heartbeat_at TEXT NOT NULL,
    released_at TEXT
  );`);
  let clock = Date.parse("2026-01-01T00:00:00.000Z");
  const claims = createClaimService(db, {
    memberById: (_db, id) => PEOPLE[id] || null,
    now: () => new Date(clock).toISOString(),
  });
  return { claims, advance: (ms: number) => (clock += ms) };
}

test("the first person to steer a session takes it", () => {
  const { claims } = setup();
  assert.equal(claims.holder("s1"), null);
  const taken = claims.claim("s1", PEOPLE.minh);
  assert.equal(taken.ok, true);
  assert.equal(claims.holder("s1")?.displayName, "Minh");
  assert.equal(taken.ok && taken.takenFrom, null);
});

test("a second person is told who has it rather than talking over them", () => {
  const { claims } = setup();
  claims.claim("s1", PEOPLE.minh);
  const blocked = claims.claim("s1", PEOPLE.hoa);
  assert.equal(blocked.ok, false);
  assert.match(
    blocked.ok === false ? blocked.reason : "",
    /Minh is steering this session/,
  );
  assert.equal(
    claims.holder("s1")?.memberId,
    "minh",
    "the holder must not change",
  );

  const send = claims.maySteer("s1", PEOPLE.hoa);
  assert.equal(send.ok, false);
  assert.equal(send.ok === false ? send.holder?.displayName : null, "Minh");
});

test("the holder keeps it by saying so, and re-claiming is not taking it from themselves", () => {
  const { claims, advance } = setup();
  claims.claim("s1", PEOPLE.minh);
  advance(60_000);
  assert.ok(claims.heartbeat("s1", "minh"));
  assert.equal(claims.holder("s1")?.memberId, "minh");
  const again = claims.claim("s1", PEOPLE.minh);
  assert.equal(again.ok, true);
  assert.equal(again.ok && again.takenFrom, null);
  // Someone who does not hold it cannot keep it alive on the holder's behalf.
  assert.equal(claims.heartbeat("s1", "hoa"), null);
});

test("a claim nobody is keeping alive goes stale, so a closed laptop does not lock the session", () => {
  const { claims, advance } = setup();
  claims.claim("s1", PEOPLE.minh);
  advance(CLAIM_IDLE_MS + 1000);
  assert.equal(claims.holder("s1"), null, "an idle claim holds nothing");
  // The row is still there, so the interface can still say who had it.
  assert.equal(claims.current("s1")?.displayName, "Minh");
  assert.equal(claims.current("s1")?.stale, true);
  const next = claims.claim("s1", PEOPLE.hoa);
  assert.equal(next.ok, true);
  assert.equal(claims.holder("s1")?.memberId, "hoa");
});

test("a viewer can watch but never steer", () => {
  const { claims } = setup();
  const refused = claims.claim("s1", PEOPLE.linh);
  assert.equal(refused.ok, false);
  assert.match(refused.ok === false ? refused.reason : "", /viewer can watch/);
  assert.equal(
    claims.holder("s1"),
    null,
    "a refused claim leaves the session free",
  );
  const send = claims.maySteer("s1", PEOPLE.linh);
  assert.equal(send.ok, false);
});

test("the owner can take a session outright, because the alternative is one nobody can unstick", () => {
  const { claims } = setup();
  claims.claim("s1", PEOPLE.minh);
  assert.equal(
    claims.claim("s1", PEOPLE.owner).ok,
    false,
    "not without meaning it",
  );
  const taken = claims.claim("s1", PEOPLE.owner, { force: true });
  assert.equal(taken.ok, true);
  assert.equal(taken.ok && taken.takenFrom?.displayName, "Minh");
  assert.equal(claims.holder("s1")?.memberId, "owner");
  // An editor cannot do the same.
  assert.equal(claims.claim("s1", PEOPLE.hoa, { force: true }).ok, false);
});

test("releasing hands the session to whoever speaks next, and only the holder may release", () => {
  const { claims } = setup();
  claims.claim("s1", PEOPLE.minh);
  assert.deepEqual(claims.release("s1", "hoa"), { released: false });
  assert.equal(claims.holder("s1")?.memberId, "minh");
  assert.deepEqual(claims.release("s1", "minh"), { released: true });
  assert.equal(claims.holder("s1"), null);
  assert.equal(claims.claim("s1", PEOPLE.hoa).ok, true);
});

test("a workspace with no members steers freely, so one person never meets this at all", () => {
  const { claims } = setup();
  const send = claims.maySteer("s1", null);
  assert.equal(send.ok, true);
  assert.equal(send.ok && send.claim, null);
});

test("speaking into a free session claims it on the way through", () => {
  const { claims } = setup();
  const send = claims.maySteer("s1", PEOPLE.minh);
  assert.equal(send.ok, true);
  assert.equal(
    claims.holder("s1")?.memberId,
    "minh",
    "the speaker now holds it",
  );
  assert.equal(claims.maySteer("s1", PEOPLE.hoa).ok, false);
});
