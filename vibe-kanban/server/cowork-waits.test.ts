import assert from "node:assert/strict";
import test from "node:test";
import { createCoworkWaits } from "./cowork-waits.ts";

/**
 * The domain decides when a wait is over; this is the half that does the waking. So the domain is stubbed with
 * exactly what it would have said, and what is under test is whether the right agent is woken with the right
 * words — including when the news is bad.
 */
function harness(settled: any[] = []) {
  const parked: any[] = [];
  const woken: any[] = [];
  const closed: any[] = [];
  const opened: any[] = [];
  const waits = createCoworkWaits({
    db: {},
    deps: {
      openCoworkWait: (_db: any, input: any) => {
        const wait = { id: `w${opened.length + 1}`, ...input };
        opened.push(wait);
        return wait;
      },
      settleCoworkWaits: () => settled,
      closeCoworkWait: (_db: any, input: any) => closed.push(input),
      listCowork: () => [{ id: "link-1" }],
      listCoworkParts: () => [{ id: "p1", title: "the parser" }],
      listCoworkWaits: () => [],
    },
    persistence: {
      requestInput: (sessionId: string, input: any) =>
        parked.push({ sessionId, ...input }),
      answerInput: async (sessionId: string, requestId: string, response: unknown) => {
        woken.push({ sessionId, requestId, response });
      },
      session: () => ({ status: "running" }),
    },
    code: () => "JF4XYWDB",
  });
  return { waits, parked, woken, closed, opened };
}

test("waiting for nothing is not waiting", () => {
  const { waits, parked } = harness();
  const answer = waits.park({ ticketId: 1, waitingOn: [], sessionId: "s1" });
  assert.equal(answer.ready, true);
  assert.deepEqual(parked, [], "an agent told to wait for nothing carries on");
});

test("parking a run puts it in the same place a question would", () => {
  const { waits, parked, opened } = harness();
  waits.park({
    ticketId: 1,
    coworkId: "link-1",
    waitingOn: ["p1"],
    sessionId: "s1",
  });
  assert.equal(opened.length, 1);
  assert.equal(parked.length, 1);
  assert.equal(parked[0].sessionId, "s1");
  assert.equal(parked[0].kind, "cowork-wait");
  assert.match(parked[0].prompt, /the parser/);
  // The agent has to know this ends either way, or it will invent a fallback.
  assert.match(parked[0].prompt, /or when it is not coming/);
  // The wait and the parked request must agree on it, because waking is done by request id: written one way
  // and read another, everything looks right and nobody is ever woken.
  assert.match(parked[0].requestId, /^cowork-wait:/);
  assert.equal(opened[0].requestId, parked[0].requestId);
});

test("a wait with no session parks nothing — a terminal is doing the blocking", () => {
  const { waits, parked, opened } = harness();
  waits.park({ ticketId: 1, waitingOn: ["p1"] });
  assert.equal(opened.length, 1, "the wait is still written down");
  assert.deepEqual(parked, [], "but no gateway session is parked");
});

test("good news wakes the agent and tells it to carry on", async () => {
  const { waits, woken, closed } = harness([
    {
      wait: { id: "w1", sessionId: "s1", requestId: "cowork-wait:w1" },
      status: "ready",
      reason: "the parser",
    },
  ]);
  await waits.settle(1);
  assert.equal(closed[0].status, "ready");
  assert.equal(woken.length, 1);
  assert.match(String(woken[0].response), /has landed: the parser/);
  assert.match(String(woken[0].response), /Carry on with your part/);
});

test("bad news wakes the agent too, and tells it not to do their work", async () => {
  const { waits, woken, closed } = harness([
    {
      wait: { id: "w1", sessionId: "s1", requestId: "cowork-wait:w1" },
      status: "failed",
      reason: "vk-bob has stopped answering",
    },
  ]);
  await waits.settle(1);
  assert.equal(closed[0].status, "failed");
  // An agent still parked at midnight is unrecoverable; one that resumes and reports is not.
  assert.match(String(woken[0].response), /is not coming: vk-bob has stopped answering/);
  assert.match(String(woken[0].response), /Say so in the shared conversation and stop/);
  assert.match(String(woken[0].response), /rather than doing their part yourself/);
});

test("a wait whose agent is gone is closed rather than left claiming somebody is working", async () => {
  const closed: any[] = [];
  const waits = createCoworkWaits({
    db: {},
    deps: {
      listCoworkWaits: () => [{ id: "w9", sessionId: "s9" }],
      closeCoworkWait: (_db: any, input: any) => closed.push(input),
      openCoworkWait: () => ({}),
      settleCoworkWaits: () => [],
      listCowork: () => [],
      listCoworkParts: () => [],
    },
    persistence: {
      requestInput: () => undefined,
      answerInput: async () => undefined,
      session: () => ({ status: "orphaned" }),
    },
    code: () => "JF4XYWDB",
  });
  waits.recover();
  assert.equal(closed[0].status, "abandoned");
  assert.match(closed[0].reason, /did not survive a restart/);
});

test("a session cancelled while parked does not stop the rest being woken", async () => {
  const woken: any[] = [];
  const waits = createCoworkWaits({
    db: {},
    deps: {
      settleCoworkWaits: () => [
        { wait: { id: "w1", sessionId: "gone", requestId: "r1" }, status: "ready", reason: "a" },
        { wait: { id: "w2", sessionId: "here", requestId: "r2" }, status: "ready", reason: "b" },
      ],
      closeCoworkWait: () => undefined,
      openCoworkWait: () => ({}),
      listCowork: () => [],
      listCoworkParts: () => [],
      listCoworkWaits: () => [],
    },
    persistence: {
      requestInput: () => undefined,
      answerInput: async (sessionId: string) => {
        if (sessionId === "gone") throw new Error("pending input request not found");
        woken.push(sessionId);
      },
      session: () => ({ status: "running" }),
    },
    code: () => "JF4XYWDB",
  });
  await waits.settle(1);
  assert.deepEqual(woken, ["here"]);
});
