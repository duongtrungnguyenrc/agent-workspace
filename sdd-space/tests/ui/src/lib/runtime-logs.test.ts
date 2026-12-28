import { test } from "node:test";
import assert from "node:assert/strict";
import { logWindow, mergeLogs } from "../../../../ui/src/lib/runtime-logs.ts";

test("runtime log window stays bounded at the first, middle and final row", () => {
  assert.deepEqual(logWindow(0, 0, 500), [0, 0]);
  assert.deepEqual(logWindow(10000, 0, 480), [0, 15]);
  assert.deepEqual(logWindow(10000, 4801, 480), [95, 116]);
  assert.deepEqual(logWindow(10000, 479520, 480), [9985, 10000]);
  assert.deepEqual(logWindow(2, 4801, 480), [0, 2]);
});

test("overlapping runtime replies keep a bounded newest-first tail", () => {
  const current = Array.from({ length: 2000 }, (_, i) => ({ id: 2000 - i }));
  const logs = mergeLogs(current, [{ id: 2002 }, { id: 2001 }, { id: 2000 }]);
  assert.equal(logs.length, 2000);
  assert.deepEqual(
    logs.slice(0, 4).map((row) => row.id),
    [2002, 2001, 2000, 1999],
  );
  assert.equal(logs.at(-1)?.id, 3);
  assert.deepEqual(mergeLogs(logs, [{ id: 2001 }]), logs);
});

test("inline output shifts later rows without dropping the expanded item or the tail", () => {
  assert.deepEqual(logWindow(100, 480, 96, 9, 288), [4, 15]);
  assert.deepEqual(logWindow(100, 5088, 96, 9, 288), [93, 100]);
  assert.deepEqual(logWindow(100, 4992, 96, 99, 288), [94, 100]);
});
