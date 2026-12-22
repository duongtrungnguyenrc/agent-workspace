import assert from "node:assert/strict";
import test from "node:test";
import {
  MONITOR_LIMIT,
  monitorProgress,
  monitorProgressPercent,
  refreshMonitored,
  stopMonitoring,
  worthMonitoring,
} from "../../../../ui/src/lib/progress-monitors.ts";

const ticket = (id: number, done = 0, total = 3) =>
  ({
    id,
    title: `SDD-${id}`,
    plan_steps: Array.from({ length: total }, (_, index) => ({
      text: `step ${index + 1}`,
      status: index < done ? "completed" : "pending",
    })),
  }) as any;

test("two agents working at once are two rows, not a fight over one", () => {
  // The second ticket used to replace the first, so whoever was watching it lost the thread mid-run.
  const one = monitorProgress([], ticket(1));
  const both = monitorProgress(one, ticket(2));
  assert.deepEqual(
    both.map((item) => item.id),
    [2, 1],
  );
});

test("the ticket that just moved comes to the front, without appearing twice", () => {
  let list = monitorProgress([], ticket(1));
  list = monitorProgress(list, ticket(2));
  list = monitorProgress(list, ticket(1, 2));
  assert.deepEqual(
    list.map((item) => item.id),
    [1, 2],
  );
  assert.equal(monitorProgressPercent(list[0]), 67);
});

test("the oldest drops off rather than the stack owning the screen", () => {
  let list: any[] = [];
  for (let id = 1; id <= MONITOR_LIMIT + 2; id += 1) list = monitorProgress(list, ticket(id));
  assert.equal(list.length, MONITOR_LIMIT);
  assert.equal(list[0].id, MONITOR_LIMIT + 2);
  // The two that fell off the end are the ones that moved longest ago.
  assert.equal(
    list.some((item) => item.id === 1 || item.id === 2),
    false,
  );
});

test("a ticket with no checklist has no progress to report", () => {
  assert.equal(worthMonitoring(ticket(1)), true);
  assert.equal(worthMonitoring({ id: 1, plan_steps: [] } as any), false);
  assert.equal(worthMonitoring(null), false);
  // It is never added, and one already being watched is dropped when its checklist goes away.
  assert.deepEqual(monitorProgress([], { id: 9, plan_steps: [] } as any), []);
  const watched = monitorProgress([], ticket(3));
  assert.deepEqual(refreshMonitored(watched, { id: 3, plan_steps: [] } as any), []);
});

test("a refresh updates what is watched and never adds what is not", () => {
  const watched = monitorProgress([], ticket(4));
  const updated = refreshMonitored(watched, ticket(4, 3));
  assert.equal(monitorProgressPercent(updated[0]), 100);
  assert.deepEqual(refreshMonitored(watched, ticket(7)), watched);
});

test("closing one leaves the others running", () => {
  let list = monitorProgress([], ticket(1));
  list = monitorProgress(list, ticket(2));
  assert.deepEqual(
    stopMonitoring(list, 2).map((item) => item.id),
    [1],
  );
  assert.deepEqual(stopMonitoring(list, 99), list);
});
