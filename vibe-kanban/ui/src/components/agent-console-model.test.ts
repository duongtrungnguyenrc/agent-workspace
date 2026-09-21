import assert from "node:assert/strict";
import test from "node:test";
import {
  activeConsoleRun,
  applyConsoleEvent,
  buildTicketAgentPrompt,
  consoleRunAction,
  consoleSuggestions,
  consoleTimeline,
  consoleTranscript,
  consoleUsage,
  consoleWorking,
  resolveConsoleTarget,
  resumableConsoleRun,
  sameTranscriptItem,
} from "./agent-console-model.ts";

const history: any = {
  conversation: { id: "c" },
  messages: [
    {
      id: "m",
      runId: null,
      role: "user",
      content: "hello",
      createdAt: "2026-01-01T00:00:01Z",
    },
  ],
  runs: [
    { id: "done", status: "completed", session: {}, events: [] },
    {
      id: "live",
      status: "running",
      session: { id: "s" },
      events: [
        {
          runId: "live",
          sequence: 1,
          type: "output.delta",
          payload: { delta: "hi" },
          createdAt: "2026-01-01T00:00:02Z",
        },
      ],
    },
  ],
};

test("console model finds active and resumable runs and orders persisted messages with events", () => {
  assert.equal(activeConsoleRun(history)?.id, "live");
  assert.equal(resumableConsoleRun(history)?.id, "live");
  assert.deepEqual(
    consoleTimeline(history).map((item) => item.label),
    ["user", "output.delta"],
  );
});
test("resumable run ignores newer proxy runs without sessions", () => {
  const value = {
    ...history,
    runs: [
      ...history.runs,
      { id: "proxy", status: "completed", session: null, events: [] },
    ],
  };
  assert.equal(resumableConsoleRun(value)?.id, "live");
});
test("console distinguishes resume from terminal retry", () => {
  assert.equal(consoleRunAction("interrupted"), "resume");
  assert.equal(consoleRunAction("orphaned"), "resume");
  assert.equal(consoleRunAction("failed"), "retry");
  assert.equal(consoleRunAction("running"), null);
});
test("ticket context is explicit and can be disabled", () => {
  const ticket: any = {
    id: 10,
    title: "Console",
    specification: "Use the UI",
    execution_plan: "- [x] Build",
    open_questions: "",
  };
  assert.match(
    buildTicketAgentPrompt(ticket, "Continue", true),
    /VK-10: Console[\s\S]*Use the UI[\s\S]*Continue/,
  );
  assert.equal(buildTicketAgentPrompt(ticket, "Continue", false), "Continue");
});
test("console target distinguishes models, aliases, and policies", async () => {
  assert.deepEqual(
    await resolveConsoleTarget(
      "codex",
      { id: "model-a", kind: "model" },
      async () => ({ selected: {} }),
    ),
    { runtimeId: "codex", modelId: "model-a", routeId: undefined },
  );
  assert.deepEqual(
    await resolveConsoleTarget(
      "codex",
      { id: "alias-a", kind: "route", modelId: "model-a" },
      async () => ({ selected: {} }),
    ),
    { runtimeId: "codex", modelId: "model-a", routeId: "alias-a" },
  );
  const decision = {
    selected: { runtimeId: "claude-code", modelId: "model-b" },
  };
  assert.deepEqual(
    await resolveConsoleTarget(
      "codex",
      { id: "auto", kind: "policy" },
      async () => decision,
    ),
    {
      runtimeId: "claude-code",
      modelId: "model-b",
      policyId: "auto",
      decision,
    },
  );
});

const transcriptHistory: any = {
  conversation: { id: "c" },
  messages: [
    {
      id: "m1",
      runId: "run",
      role: "user",
      content: "add a button",
      createdAt: "2026-01-01T00:00:00Z",
    },
  ],
  runs: [
    {
      id: "run",
      status: "running",
      session: { id: "s" },
      usage: { inputTokens: 10, outputTokens: 4, estimatedCostUsd: 0.02 },
      events: [
        {
          runId: "run",
          sequence: 0,
          type: "run.status",
          payload: { status: "queued" },
          createdAt: "2026-01-01T00:00:00Z",
        },
        {
          runId: "run",
          sequence: 1,
          type: "route.selected",
          payload: { reason: "policy" },
          createdAt: "2026-01-01T00:00:01Z",
        },
        {
          runId: "run",
          sequence: 2,
          type: "output.delta",
          payload: { channel: "answer", delta: "I will " },
          createdAt: "2026-01-01T00:00:02Z",
        },
        {
          runId: "run",
          sequence: 3,
          type: "output.delta",
          payload: { channel: "answer", delta: "edit the toolbar." },
          createdAt: "2026-01-01T00:00:03Z",
        },
        {
          runId: "run",
          sequence: 4,
          type: "tool.activity",
          payload: {
            id: "t1",
            name: "Edit",
            status: "running",
            summary: "toolbar.tsx",
          },
          createdAt: "2026-01-01T00:00:04Z",
        },
        {
          runId: "run",
          sequence: 5,
          type: "tool.activity",
          payload: {
            id: "t1",
            name: "Edit",
            status: "completed",
            summary: "toolbar.tsx",
          },
          createdAt: "2026-01-01T00:00:05Z",
        },
        {
          runId: "run",
          sequence: 6,
          type: "workspace.changed",
          payload: { paths: ["ui/toolbar.tsx"] },
          createdAt: "2026-01-01T00:00:06Z",
        },
        {
          runId: "run",
          sequence: 7,
          type: "output.delta",
          payload: { channel: "stderr", delta: "warning: unused import" },
          createdAt: "2026-01-01T00:00:07Z",
        },
        {
          runId: "run",
          sequence: 8,
          type: "output.delta",
          payload: { channel: "answer", delta: "Done." },
          createdAt: "2026-01-01T00:00:08Z",
        },
        {
          runId: "run",
          sequence: 9,
          type: "input.requested",
          payload: { requestId: "r1" },
          createdAt: "2026-01-01T00:00:09Z",
        },
      ],
    },
  ],
};

test("transcript reads as a conversation: answers merge, a tool call is one updating line, noise stays out", () => {
  const items = consoleTranscript(transcriptHistory);
  // Runtime chatter on stderr stays out of a healthy run.
  assert.deepEqual(
    items.map((item) => item.kind),
    ["user", "notice", "assistant", "tool", "files", "assistant"],
  );
  assert.equal((items[2] as any).text, "I will edit the toolbar.");
  assert.equal((items[2] as any).streaming, false);
  assert.equal((items[3] as any).status, "completed");
  assert.deepEqual((items[4] as any).paths, ["ui/toolbar.tsx"]);
  // Only the newest answer of a live run is still being written to.
  assert.equal((items[5] as any).streaming, true);
});

test("stderr is kept for a failed run, where it is the only explanation there is", () => {
  const failed = {
    ...transcriptHistory,
    runs: [{ ...transcriptHistory.runs[0], status: "failed" }],
  };
  const output = consoleTranscript(failed).find(
    (item: any) => item.kind === "output",
  ) as any;
  assert.equal(output?.channel, "stderr");
  assert.equal(output?.text, "warning: unused import");
});

test("the same session announced twice is one line in the conversation", () => {
  const repeated = {
    ...transcriptHistory,
    runs: [
      {
        ...transcriptHistory.runs[0],
        events: [
          {
            runId: "run",
            sequence: 1,
            type: "runtime.resume",
            payload: { resumeId: "thread-1" },
            createdAt: "2026-01-01T00:00:01Z",
          },
          {
            runId: "run",
            sequence: 2,
            type: "runtime.resume",
            payload: { resumeId: "thread-1" },
            createdAt: "2026-01-01T00:00:02Z",
          },
          {
            runId: "run",
            sequence: 3,
            type: "runtime.backend",
            payload: { backend: "app-server" },
            createdAt: "2026-01-01T00:00:03Z",
          },
          {
            runId: "run",
            sequence: 4,
            type: "runtime.resume",
            payload: { resumeId: "thread-2" },
            createdAt: "2026-01-01T00:00:04Z",
          },
        ],
      },
    ],
  };
  const notices = consoleTranscript(repeated).filter(
    (item: any) => item.kind === "notice",
  ) as any[];
  assert.deepEqual(
    notices.map((item) => `${item.label}:${item.text}`),
    ["Session:thread-1", "Runtime:app-server", "Session:thread-2"],
  );
});

test("a question with numbered choices becomes something to click, recommendation first", () => {
  const asked = (text: string) =>
    consoleSuggestions([
      {
        kind: "assistant",
        id: "a",
        at: "t",
        runId: "run",
        text,
        streaming: false,
      },
    ] as any);
  const menu = asked(
    "What would you like help with?\n\n1. Implement a ticket\n2. Create documentation (recommended)\n3. Review code",
  );
  assert.deepEqual(
    menu.map((item) => item.value),
    ["Create documentation", "Implement a ticket", "Review code"],
  );
  assert.deepEqual(
    menu.map((item) => item.recommended),
    [true, false, false],
  );

  // A plan or a summary is not a menu, and neither is a single choice or an answer still being written.
  assert.deepEqual(
    asked("Here is what I changed.\n\n1. Renamed the toolbar\n2. Added a test"),
    [],
  );
  assert.deepEqual(asked("Shall I continue?\n\n1. Yes"), []);
  assert.deepEqual(
    consoleSuggestions([
      {
        kind: "assistant",
        id: "a",
        at: "t",
        runId: "run",
        text: "Pick one:\n1. A\n2. B",
        streaming: true,
      },
    ] as any),
    [],
  );
  assert.deepEqual(consoleSuggestions([]), []);
});

test("a structured request offers its own options, and an approval keeps its own buttons", () => {
  const items = [
    {
      kind: "assistant",
      id: "a",
      at: "t",
      runId: "run",
      text: "Pick one:\n1. A\n2. B",
      streaming: false,
    },
  ] as any;
  const request = {
    kind: "text",
    metadata: {
      options: ["Keep going", { label: "Stop here", recommended: true }],
    },
  };
  assert.deepEqual(
    consoleSuggestions(items, request as any).map((item) => [
      item.value,
      item.recommended,
    ]),
    [
      ["Stop here", true],
      ["Keep going", false],
    ],
  );
  assert.deepEqual(
    consoleSuggestions(items, {
      kind: "approval",
      metadata: { options: ["allow", "deny"] },
    } as any),
    [],
  );
  // A text request without options still falls back to what the agent listed.
  assert.deepEqual(
    consoleSuggestions(items, { kind: "text", metadata: {} } as any).map(
      (item) => item.value,
    ),
    ["A", "B"],
  );
});

test("a finished run leaves nothing marked as streaming", () => {
  const finished = {
    ...transcriptHistory,
    runs: [{ ...transcriptHistory.runs[0], status: "completed" }],
  };
  assert.equal(
    consoleTranscript(finished).some((item: any) => item.streaming),
    false,
  );
});

test("streamed events apply in place, ignore duplicates, and ask for a reload only for an unknown run", () => {
  const event: any = {
    runId: "run",
    sequence: 10,
    type: "output.delta",
    payload: { channel: "answer", delta: " Anything else?" },
    createdAt: "2026-01-01T00:00:10Z",
  };
  const applied = applyConsoleEvent(transcriptHistory, event)!;
  assert.equal(applied.runs[0].events.length, 11);
  assert.equal(applyConsoleEvent(applied, event), applied);
  assert.equal(
    applyConsoleEvent(transcriptHistory, { ...event, runId: "other" }),
    null,
  );
  assert.equal(
    consoleTranscript(applied).filter((item) => item.kind === "assistant")
      .length,
    2,
  );
});

test("a run that reports it finished stops looking live, so the stop button and the cursor go away", () => {
  const streaming = applyConsoleEvent(transcriptHistory, {
    runId: "run",
    sequence: 10,
    type: "output.delta",
    payload: { channel: "answer", delta: " Nearly done." },
    createdAt: "2026-01-01T00:00:10Z",
  } as any)!;
  assert.equal(activeConsoleRun(streaming)?.id, "run");
  assert.equal(
    consoleTranscript(streaming).some((item: any) => item.streaming),
    true,
  );

  const finished = applyConsoleEvent(streaming, {
    runId: "run",
    sequence: 11,
    type: "run.status",
    payload: { status: "completed" },
    createdAt: "2026-01-01T00:00:11Z",
  } as any)!;
  assert.equal(finished.runs[0].status, "completed");
  assert.equal(finished.runs[0].session?.status, "completed");
  assert.equal(
    activeConsoleRun(finished),
    undefined,
    "nothing is still running, so there is nothing to stop",
  );
  assert.equal(
    consoleTranscript(finished).some((item: any) => item.streaming),
    false,
    "and nothing is still being written",
  );

  // A status that is not terminal still moves the run along, and an unrelated event leaves it alone.
  assert.equal(
    applyConsoleEvent(transcriptHistory, {
      runId: "run",
      sequence: 12,
      type: "run.status",
      payload: { status: "running" },
      createdAt: "t",
    } as any)!.runs[0].status,
    "running",
  );
  assert.equal(
    applyConsoleEvent(transcriptHistory, {
      runId: "run",
      sequence: 13,
      type: "tool.activity",
      payload: { id: "t9", status: "completed" },
      createdAt: "t",
    } as any)!.runs[0].status,
    "running",
  );
  assert.equal(
    applyConsoleEvent(transcriptHistory, {
      runId: "run",
      sequence: 14,
      type: "runtime.terminal",
      payload: { status: "failed" },
      createdAt: "t",
    } as any)!.runs[0].status,
    "failed",
  );
});

test("usage totals come from the runs rather than from the conversation", () => {
  assert.deepEqual(consoleUsage(transcriptHistory), {
    inputTokens: 10,
    outputTokens: 4,
    cachedInputTokens: 0,
    estimatedCostUsd: 0.02,
  });
});

test("a diagnosis of a failed run reads as a diagnosis, not as a raw event", () => {
  const diagnosed = {
    ...transcriptHistory,
    runs: [
      {
        ...transcriptHistory.runs[0],
        status: "failed",
        events: [
          {
            runId: "run",
            sequence: 1,
            type: "run.triage",
            payload: {
              cause: "the thread was gone",
              fix: "start a fresh session",
              confidence: "high",
            },
            createdAt: "2026-01-01T00:00:01Z",
          },
        ],
      },
    ],
  };
  const notice = consoleTranscript(diagnosed).find(
    (item: any) => item.kind === "notice",
  ) as any;
  assert.equal(notice.label, "Diagnosis");
  assert.equal(notice.text, "the thread was gone · start a fresh session");
});

test("a row knows when it has nothing new to show, and when it does", () => {
  const answer = (text: string, streaming = false) =>
    ({
      kind: "assistant",
      id: "a1",
      at: "t",
      runId: "run",
      text,
      streaming,
    }) as any;
  assert.equal(
    sameTranscriptItem(answer("hi"), answer("hi")),
    true,
    "the same answer rebuilt from events is still the same answer",
  );
  assert.equal(
    sameTranscriptItem(answer("hi"), answer("hi there")),
    false,
    "a growing answer has to re-render",
  );
  assert.equal(
    sameTranscriptItem(answer("hi", true), answer("hi", false)),
    false,
    "the cursor stops blinking when the run ends",
  );

  const tool = (status: string, detail = "") =>
    ({
      kind: "tool",
      id: "t1",
      at: "t",
      runId: "run",
      name: "Edit",
      status,
      summary: "toolbar.tsx",
      detail,
      patch: "",
    }) as any;
  assert.equal(sameTranscriptItem(tool("running"), tool("running")), true);
  assert.equal(sameTranscriptItem(tool("running"), tool("completed")), false);
  assert.equal(
    sameTranscriptItem(tool("completed"), tool("completed", "PASS")),
    false,
    "output arriving late still has to show",
  );

  const plan = (statuses: string[]) =>
    ({
      kind: "plan",
      id: "p1",
      at: "t",
      runId: "run",
      steps: statuses.map((status, index) => ({
        text: `step ${index}`,
        status,
      })),
    }) as any;
  assert.equal(
    sameTranscriptItem(
      plan(["completed", "pending"]),
      plan(["completed", "pending"]),
    ),
    true,
  );
  assert.equal(
    sameTranscriptItem(
      plan(["completed", "pending"]),
      plan(["completed", "completed"]),
    ),
    false,
  );
  assert.equal(
    sameTranscriptItem(plan(["completed"]), plan(["completed", "pending"])),
    false,
  );

  // Different rows are never the same row, whatever they contain.
  assert.equal(
    sameTranscriptItem(answer("hi"), { ...answer("hi"), id: "a2" }),
    false,
  );
  assert.equal(
    sameTranscriptItem(answer("hi"), { ...answer("hi"), kind: "user" }),
    false,
  );
});

const liveSession = (events: any[]) => ({
  conversation: { id: "c" },
  messages: [],
  runs: [
    {
      id: "live",
      status: "running",
      session: { id: "s" },
      events: events.map((event, index) => ({
        runId: "live",
        sequence: index + 1,
        createdAt: `2026-01-01T00:00:0${index}Z`,
        ...event,
      })),
    },
  ],
});

test("a session that has answered and is holding the conversation open is not working", () => {
  // A Claude run keeps its input stream open after a turn, so the run never goes terminal on its own.
  const answered: any = liveSession([
    {
      type: "output.delta",
      payload: { channel: "answer", delta: "here it is" },
    },
    { type: "usage.updated", payload: { outputTokens: 5 } },
    { type: "turn.completed", payload: { status: "completed" } },
  ]);
  assert.equal(consoleWorking(answered), false);
  // The run is still the live one: a follow-up continues it rather than starting a new one.
  assert.equal(activeConsoleRun(answered)?.id, "live");

  const transcript = consoleTranscript(answered);
  const answer = transcript.find((item) => item.kind === "assistant") as any;
  assert.equal(answer.text, "here it is");
  // No blinking cursor on an answer that finished arriving.
  assert.equal(answer.streaming, false);
  // The turn boundary is plumbing, not something to read in the conversation.
  assert.equal(
    transcript.some((item) => item.kind === "notice"),
    false,
  );
});

test("an agent mid-answer is working, and says so", () => {
  const writing: any = liveSession([
    {
      type: "output.delta",
      payload: { channel: "answer", delta: "working on it" },
    },
  ]);
  assert.equal(consoleWorking(writing), true);
  const answer = consoleTranscript(writing).find(
    (item) => item.kind === "assistant",
  ) as any;
  assert.equal(answer.streaming, true);
});

test("a follow-up after a finished turn is working again", () => {
  const again: any = liveSession([
    { type: "output.delta", payload: { channel: "answer", delta: "first" } },
    { type: "turn.completed", payload: { status: "completed" } },
    {
      type: "tool.activity",
      payload: { id: "t", name: "Bash", status: "running" },
    },
  ]);
  assert.equal(consoleWorking(again), true);
});

test("a run that has produced nothing yet is starting up, which counts as working", () => {
  assert.equal(consoleWorking(liveSession([]) as any), true);
  assert.equal(
    consoleWorking(
      liveSession([
        { type: "runtime.backend", payload: { backend: "sdk" } },
      ]) as any,
    ),
    true,
  );
});

test("a finished run is not working, and there is nothing to stop", () => {
  const done: any = {
    conversation: { id: "c" },
    messages: [],
    runs: [
      { id: "done", status: "completed", session: { id: "s" }, events: [] },
    ],
  };
  assert.equal(consoleWorking(done), false);
  assert.equal(consoleWorking(null), false);
});

test("a streamed turn boundary lands on the history already on screen", () => {
  const live: any = liveSession([
    { type: "output.delta", payload: { channel: "answer", delta: "hi" } },
  ]);
  const applied = applyConsoleEvent(live, {
    runId: "live",
    sequence: 2,
    type: "turn.completed",
    payload: { status: "completed" },
    createdAt: "2026-01-01T00:00:09Z",
  } as any);
  assert.equal(consoleWorking(applied), false);
  // The session stays open, so the run keeps its status and the console keeps sending to it.
  assert.equal(applied?.runs[0].status, "running");
});
