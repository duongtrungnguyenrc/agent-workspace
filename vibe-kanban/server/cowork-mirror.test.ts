import assert from "node:assert/strict";
import test from "node:test";
import { createCoworkMirror, RUN_ENDINGS } from "./cowork-mirror.ts";

function mirror(options: { ticketId?: number | null; kind?: string } = {}) {
  const said: any[] = [];
  const events: any[] = [];
  const instance = createCoworkMirror({
    persistence: {
      repository: {
        run: (id: string) =>
          id === "run-1"
            ? { id, kind: options.kind ?? "agent", conversationId: "conv-1" }
            : null,
        conversation: () => ({
          id: "conv-1",
          ticketId: options.ticketId === undefined ? 7 : options.ticketId,
        }),
      },
      events: () => events,
    },
    links: () => [{ id: "link-1" }],
    say: async (input) => {
      said.push(input);
    },
    author: () => "vk-alice's agent",
  });
  return { instance, said, events };
}

const status = (value: string) => ({
  type: "run.status",
  runId: "run-1",
  payload: { status: value },
});

test("an agent run's ending is 'completed', and that is what the other side hears about", () => {
  const { instance, said, events } = mirror();
  events.push(
    { type: "output.delta", payload: { channel: "answer", delta: "Capped " } },
    { type: "output.delta", payload: { channel: "reasoning", delta: "hmm " } },
    { type: "output.delta", payload: { channel: "answer", delta: "at five." } },
  );

  instance.handle(status("running"));
  assert.equal(said.length, 1);
  assert.equal(said[0].body, "started working on it");
  assert.equal(said[0].kind, "agent");
  assert.equal(said[0].author, "vk-alice's agent");

  // The bug this exists for: an agent run never reaches `succeeded`, so matching it sent nothing at all.
  assert.equal(RUN_ENDINGS.includes("succeeded"), false);
  instance.handle(status("succeeded"));
  assert.equal(said.length, 1, "there is no such ending for an agent run");

  instance.handle(status("completed"));
  assert.equal(said.length, 2);
  // What crosses is what the agent answered — assembled from the stream, not read out of the message table,
  // which holds the person's own prompts and nothing the agent ever said.
  assert.equal(said[1].body, "Capped at five.");
});

test("the answer is what the agent said, never its reasoning or its tools", () => {
  const { instance, events } = mirror();
  events.push(
    { type: "output.delta", payload: { channel: "reasoning", delta: "private" } },
    { type: "output.delta", payload: { channel: "stderr", delta: "noise" } },
    { type: "tool.activity", payload: { summary: "ran a command" } },
    { type: "output.delta", payload: { channel: "answer", delta: "Done." } },
  );
  assert.equal(instance.answerOf("run-1"), "Done.");
});

test("a run that ends badly says so, and brings whatever it had managed to say", () => {
  const { instance, said, events } = mirror();
  events.push({
    type: "output.delta",
    payload: { channel: "answer", delta: "I got as far as the parser" },
  });
  instance.handle(status("failed"));
  assert.match(said[0].body, /stopped: the run failed/);
  assert.match(said[0].body, /I got as far as the parser/);
});

test("a run that answered nothing still says it finished", () => {
  const { instance, said } = mirror();
  instance.handle(status("completed"));
  assert.equal(said[0].body, "finished its run without saying anything");
});

test("a run is announced once, however many questions it comes back from", () => {
  const { instance, said } = mirror();
  instance.handle(status("running"));
  instance.handle(status("waiting_for_input"));
  instance.handle(status("running"));
  instance.handle(status("running"));
  assert.equal(said.length, 1, "one start per run");
});

test("nothing crosses from a run nobody is co-working", () => {
  for (const options of [
    { ticketId: null },
    { ticketId: 0 },
    { kind: "proxy" },
  ]) {
    const { instance, said } = mirror(options);
    instance.handle(status("running"));
    instance.handle(status("completed"));
    assert.deepEqual(said, [], JSON.stringify(options));
  }
});
