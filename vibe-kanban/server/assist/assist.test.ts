import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
// The production domain is JavaScript and intentionally has no declaration surface.
// @ts-expect-error imported for schema and ticket helpers
import { createTicket, openDb } from "../../cli/domain.mjs";
import { createGatewayPersistence } from "../gateway/persistence/service.ts";
import { createAssistService, readJson } from "./service.ts";
import {
  diffReview,
  division,
  planReview,
  questionAnswer,
  runDigest,
  triage,
  election,
} from "./features.ts";

function setup(answer: string | (() => string)) {
  const directory = mkdtempSync(join(tmpdir(), "vk-assist-"));
  const previous = process.env.VIBE_KANBAN_DB;
  process.env.VIBE_KANBAN_DB = join(directory, "test.sqlite");
  const db = openDb();
  const persistence = createGatewayPersistence(db);
  const asked: any[] = [];
  const proxy = {
    async *execute(input: any) {
      asked.push(input);
      yield {
        runId: "assist-run",
        type: "output.delta",
        payload: { channel: "reasoning", delta: "thinking out loud" },
      };
      yield {
        runId: "assist-run",
        type: "output.delta",
        payload: {
          channel: "answer",
          delta: typeof answer === "function" ? answer() : answer,
        },
      };
    },
  };
  const assist = createAssistService({
    db,
    proxy,
    persistence,
    registry: {
      list: () => ({
        models: [{ id: "model-a", enabled: true }],
        routes: [],
        providers: [],
      }),
    },
    routing: { list: () => [] },
  });
  const close = () => {
    db.close();
    if (previous === undefined) delete process.env.VIBE_KANBAN_DB;
    else process.env.VIBE_KANBAN_DB = previous;
    rmSync(directory, { recursive: true, force: true });
  };
  return { db, persistence, assist, asked, close };
}

test("an answer becomes one open suggestion per subject, and reasoning never leaks into it", async () => {
  const { assist, asked, close } = setup(
    '```json\n{"cause": "the thread was gone", "fix": "start a fresh session", "confidence": "high"}\n```',
  );
  try {
    const first = await assist.suggest({
      kind: triage.kind,
      subjectType: "run",
      subjectId: "run-1",
      system: triage.system,
      prompt: "why did it fail",
      expectJson: true,
      shape: triage.shape,
    });
    assert.equal(first.title, "the thread was gone");
    assert.equal(first.body, "start a fresh session");
    assert.deepEqual(first.payload, { confidence: "high" });
    assert.equal(first.modelId, "model-a");
    assert.equal(asked[0].messages[0].role, "system");

    // Asking again replaces the card rather than stacking a second one on the same run.
    const second = await assist.suggest({
      kind: triage.kind,
      subjectType: "run",
      subjectId: "run-1",
      system: triage.system,
      prompt: "again",
      expectJson: true,
      shape: triage.shape,
    });
    const open = assist.list("run", "run-1");
    assert.deepEqual(
      open.map((item: any) => item.id),
      [second.id],
    );

    assist.resolve(second.id, "dismissed");
    assert.deepEqual(
      assist.list("run", "run-1"),
      [],
      "a dismissed suggestion does not come back",
    );
  } finally {
    close();
  }
});

test("a model that answers in prose instead of the shape asked for is refused, not stored", async () => {
  const { assist, close } = setup(
    "I think the run failed because of the network.",
  );
  try {
    await assert.rejects(
      () =>
        assist.suggest({
          kind: triage.kind,
          subjectType: "run",
          subjectId: "run-2",
          system: triage.system,
          prompt: "why",
          expectJson: true,
          shape: triage.shape,
        }),
      /shape this suggestion needs/,
    );
    assert.deepEqual(assist.list("run", "run-2"), []);
  } finally {
    close();
  }
});

test("without a configured model the workspace says so instead of pretending", async () => {
  const { db, persistence, close } = setup("{}");
  try {
    const assist = createAssistService({
      db,
      persistence,
      proxy: { async *execute() {} },
      registry: {
        list: () => ({
          models: [{ id: "model-a", enabled: false }],
          routes: [],
          providers: [],
        }),
      },
      routing: { list: () => [] },
    });
    assert.equal(assist.available(), false);
    await assert.rejects(
      () =>
        assist.ask({
          kind: "x",
          subjectType: "run",
          subjectId: "1",
          system: "s",
          prompt: "p",
        }),
      /no model is configured/,
    );
  } finally {
    close();
  }
});

test("json is read back through fences and prose, and unreadable text yields nothing", () => {
  assert.deepEqual(readJson('{"a":1}'), { a: 1 });
  assert.deepEqual(readJson('```json\n{"a":2}\n```'), { a: 2 });
  assert.deepEqual(readJson('Sure! Here it is:\n{"a":3}\nHope that helps'), {
    a: 3,
  });
  assert.deepEqual(readJson('[{"a":4}]'), [{ a: 4 }]);
  assert.equal(readJson("no json at all"), null);
  assert.equal(readJson(""), null);
});

test("a run explains itself from its own events, trimmed to what matters", () => {
  const { db, persistence, close } = setup("{}");
  try {
    const conversation = persistence.createConversation({ title: "Failing" });
    const run = persistence.startRun({
      conversationId: conversation.id,
      kind: "agent",
      runtimeId: "codex",
    });
    persistence.appendEvent(run.id, "route.selected", { modelId: "model-a" });
    persistence.appendEvent(run.id, "output.delta", {
      channel: "stderr",
      delta: "WARNING: noise",
    });
    persistence.appendEvent(run.id, "run.error", {
      code: "runtime_failed",
      message: "Missing environment variable: ROUTER_KEY",
    });
    persistence.appendEvent(run.id, "usage.updated", { inputTokens: 5 });
    const digest = runDigest(persistence, run.id);
    assert.match(
      digest.text,
      /run.error: Missing environment variable: ROUTER_KEY/,
    );
    assert.equal(
      digest.text.includes("usage.updated"),
      false,
      "usage is not part of why a run failed",
    );
    assert.equal(digest.run.runtimeId, "codex");
    assert.match(triage.prompt(digest), /Runtime: codex/);
  } finally {
    close();
  }
});

test("review shapes keep what is useful and drop what the model invented around it", () => {
  const plan = planReview.shape({
    verdict: "needs-work",
    findings: [
      { severity: "high", text: "No migration rollback" },
      { severity: "sideways", text: "Tests missing" },
    ],
    missing: ["add a rollback step"],
  });
  assert.equal(plan?.payload.verdict, "needs-work");
  assert.deepEqual(
    (plan?.payload.findings as any[]).map((item) => item.severity),
    ["high", "low"],
  );
  assert.equal(
    planReview.shape({ verdict: "ready", findings: [] })?.title,
    "The plan looks ready",
  );
  assert.equal(
    planReview.shape({ verdict: "ready" }),
    null,
    "an answer with no findings array is not an answer",
  );

  const diff = diffReview.shape({
    verdict: "needs-work",
    findings: Array.from({ length: 9 }, (_, index) => ({
      severity: "low",
      file: `a${index}.ts`,
      text: `finding ${index}`,
    })),
  });
  assert.equal(
    (diff?.payload.findings as any[]).length,
    6,
    "a long list is capped so the card stays readable",
  );

  const answer = questionAnswer.shape({
    answer: "Use a semicolon.",
    evidence: ["server/report.ts"],
    confidence: "medium",
  });
  assert.equal(answer?.payload.answer, "Use a semicolon.");
  assert.deepEqual(answer?.payload.evidence, ["server/report.ts"]);
  assert.equal(questionAnswer.shape({ evidence: [] }), null);
});

test("a ticket's plan and question prompts carry the ticket, not a summary of it", () => {
  const { db, close } = setup("{}");
  try {
    const ticket = createTicket(db, {
      title: "Add CSV export",
      type: "task",
      specification: "Write a CSV file",
      execution_plan: "- [ ] Write it",
    });
    assert.match(
      planReview.prompt(ticket),
      /Add CSV export[\s\S]*Write a CSV file[\s\S]*Write it/,
    );
    assert.match(
      questionAnswer.prompt(ticket, "Which separator?", ["server/report.ts"]),
      /server\/report.ts[\s\S]*Question: Which separator\?/,
    );
  } finally {
    close();
  }
});

test("the elector's answer is read strictly, because the whole graph is built from it", () => {
  const decided = election.shape({
    kind: "bugfix",
    workflow: "task-implementation",
    skills: ["vibe-kanban", "task-implementer"],
    specialists: [
      { key: "Data Path", focus: "where the retry state is written" },
      { key: "callers", focus: "who depends on the current behaviour" },
    ],
    reason: "Two independent questions, so worth splitting.",
  });
  assert.equal(decided!.payload.kind, "bugfix");
  assert.equal(decided!.payload.workflow, "task-implementation");
  assert.match(decided!.title, /2 parts/);
  assert.equal(decided!.body, "Two independent questions, so worth splitting.");
  // A key becomes part of a lease's identity, so it is normalised rather than trusted.
  assert.deepEqual(
    (decided!.payload.specialists as any[]).map((item) => item.key),
    ["data-path", "callers"],
  );

  // Most tickets are not worth splitting, and saying so is a real answer.
  const undivided = election.shape({
    kind: "docs",
    workflow: "documentation",
    specialists: [],
    reason: "One file.",
  });
  assert.match(undivided!.title, /undivided/);
  assert.deepEqual(undivided!.payload.specialists, []);

  // A kind nobody recognises does not become one, and the split is capped however long the list is.
  const odd = election.shape({
    kind: "refactor-everything",
    specialists: Array.from({ length: 9 }, (_item, index) => ({
      key: `part-${index}`,
      focus: "something",
    })),
  });
  assert.equal(odd!.payload.kind, "chore");
  assert.equal((odd!.payload.specialists as any[]).length, 3);

  // And an answer that is not one is refused rather than half-read.
  assert.equal(election.shape({}), null);
  assert.equal(election.shape(null), null);
  assert.deepEqual(
    election.shape({
      kind: "feature",
      specialists: [{ focus: "no key at all" }],
    })!.payload.specialists,
    [],
    "a specialist with no name is not a specialist",
  );
});

test("the elector is asked about the ticket in front of it, with what this workspace actually has", () => {
  const prompt = election.prompt({
    ticket: {
      title: "Retry storms on the webhook",
      type: "task",
      kind: null,
      raw_requirement: "It retries forever",
      specification: "Cap the retries",
      execution_plan: "",
    },
    workflows: ["task-planning", "task-implementation"],
    skills: ["vibe-kanban"],
  });
  assert.match(prompt, /Retry storms on the webhook/);
  assert.match(prompt, /task-planning, task-implementation/);
  assert.match(prompt, /vibe-kanban/);
  assert.match(prompt, /choosing the shape of the work, not doing it/);
  // The thing most likely to go wrong is over-splitting, so the instruction says so plainly.
  assert.match(prompt, /empty list is the right answer for most tickets/);
});

test("a division names a part, an owner and a boundary, and refuses anything less", () => {
  // The model's answer is the one thing here nobody controls, so the shape is where this has to hold.
  const good = division.shape({
    parts: [
      {
        title: "the retry path",
        ownerCode: "jf4xywdb",
        focus: "webhook sender only",
      },
      {
        title: "the empty states",
        ownerCode: "DDSXLYYH",
        focus: "the three list views",
      },
    ],
    reason: "Two seams that do not touch.",
  });
  assert.equal(good?.payload.parts.length, 2);
  // A code is a code however it was typed, because it has to match a workspace on the other machine.
  assert.equal(good?.payload.parts[0].ownerCode, "JF4XYWDB");
  assert.equal(good?.title, "Split into 2 parts");
  assert.equal(good?.body, "Two seams that do not touch.");

  // A part with nobody to do it is not a division, and an answer of only those is no answer.
  assert.equal(
    division.shape({ parts: [{ title: "something", focus: "somewhere" }] }),
    null,
  );
  assert.equal(division.shape({ parts: [] }), null);
  assert.equal(division.shape({}), null);
  assert.equal(division.shape(null), null);

  // Whatever the model returns, the list stays small enough to act on.
  const many = division.shape({
    parts: Array.from({ length: 40 }, (_, index) => ({
      title: `part ${index}`,
      ownerCode: "AAAA2222",
    })),
  });
  assert.equal(many?.payload.parts.length, 12);
});

test("the division prompt says who the workspaces are and which one is asking", () => {
  const prompt = division.prompt({
    ticket: {
      title: "Cap the retries",
      raw_requirement: "",
      specification: "",
    },
    workspaces: [
      { name: "vk-alice", code: "JF4XYWDB", theirs: false },
      { name: "vk-bob", code: "DDSXLYYH", theirs: true },
    ],
    said: ["vk-bob: I have the parser open already"],
  });
  assert.match(prompt, /JF4XYWDB — vk-alice \(this workspace\)/);
  assert.match(prompt, /DDSXLYYH — vk-bob$/m);
  // What has already been agreed is part of the question, or the split ignores it.
  assert.match(prompt, /I have the parser open already/);
  // The two constraints that make a split workable across machines that cannot see each other.
  assert.match(prompt, /Parts must not overlap/);
  assert.match(prompt, /seam in the code/);
});
