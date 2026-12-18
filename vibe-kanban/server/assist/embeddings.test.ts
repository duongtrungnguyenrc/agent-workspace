import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
// @ts-expect-error the production domain is JavaScript by design
import { createTicket, openDb } from "../../cli/domain.mjs";
import { cosine, createEmbeddingIndex, ticketText } from "./embeddings.ts";

// A toy embedding: one dimension per keyword, so "meaning" is testable without a network.
const KEYWORDS = ["csv", "export", "report", "login", "password", "auth"];
const vectorFor = (text: string) => KEYWORDS.map((word) => (text.toLowerCase().includes(word) ? 1 : 0));

function setup({ withModel = true } = {}) {
  const directory = mkdtempSync(join(tmpdir(), "sdd-embed-"));
  const previous = process.env.VIBE_KANBAN_DB;
  process.env.VIBE_KANBAN_DB = join(directory, "test.sqlite");
  const db = openDb();
  const calls: any[] = [];
  const fetcher = (async (_url: string, init: any) => {
    const body = JSON.parse(init.body);
    calls.push(body);
    return new Response(
      JSON.stringify({
        data: body.input.map((text: string) => ({
          embedding: vectorFor(text),
        })),
      }),
      { status: 200, headers: { "content-type": "application/json" } },
    );
  }) as unknown as typeof fetch;
  const models = withModel
    ? [
        {
          id: "text-embed",
          upstreamId: "text-embedding-3-small",
          displayName: "Embeddings",
          providerId: "p1",
          enabled: true,
        },
      ]
    : [
        {
          id: "chat",
          upstreamId: "gpt",
          displayName: "Chat",
          providerId: "p1",
          enabled: true,
        },
      ];
  const index = createEmbeddingIndex({
    db,
    fetcher,
    registry: {
      list: () => ({
        models,
        providers: [
          {
            id: "p1",
            enabled: true,
            baseUrl: "https://provider.test/v1",
            protocol: "openai-compatible",
            timeoutMs: 5_000,
          },
        ],
      }),
      provider: () => ({ credentialId: null }),
    },
    vault: {
      withCredential: async (_id: string, action: any) => action("secret"),
    },
  });
  const close = () => {
    db.close();
    if (previous === undefined) delete process.env.VIBE_KANBAN_DB;
    else process.env.VIBE_KANBAN_DB = previous;
    rmSync(directory, { recursive: true, force: true });
  };
  return { db, index, calls, models, close };
}

test("search finds the ticket that means the same thing, not the one that shares a word", async () => {
  const { db, index, close } = setup();
  try {
    createTicket(db, { title: "Export the report as CSV", type: "task" });
    createTicket(db, { title: "Fix the login password reset", type: "task" });
    const tickets = db.prepare("SELECT id, title, kind, raw_requirement, specification FROM tickets").all();
    assert.deepEqual(await index.index(tickets), {
      indexed: 2,
      skipped: 0,
      available: true,
    });

    const matches = await index.search("csv export");
    assert.equal(matches?.[0].ticketId, 1);
    assert.ok((matches?.[0].score ?? 0) > (matches?.[1]?.score ?? 0));
  } finally {
    close();
  }
});

test("only what changed is embedded again", async () => {
  const { db, index, calls, close } = setup();
  try {
    createTicket(db, { title: "Export the report as CSV", type: "task" });
    const read = () => db.prepare("SELECT id, title, kind, raw_requirement, specification FROM tickets").all();
    await index.index(read());
    assert.deepEqual(
      await index.index(read()),
      { indexed: 0, skipped: 1, available: true },
      "nothing changed, so nothing is sent",
    );

    db.prepare("UPDATE tickets SET specification = 'Now with an export button' WHERE id = 1").run();
    assert.deepEqual(await index.index(read()), {
      indexed: 1,
      skipped: 0,
      available: true,
    });
    assert.equal(calls.length, 2);
  } finally {
    close();
  }
});

test("switching embedding models invalidates vectors even when ticket text is unchanged", async () => {
  const { db, index, calls, models, close } = setup();
  try {
    createTicket(db, { title: "Export the report as CSV", type: "task" });
    const tickets = db.prepare("SELECT id, title FROM tickets").all();
    await index.index(tickets);

    models[0] = { ...models[0], id: "replacement-embed", upstreamId: "replacement" };
    assert.deepEqual(await index.search("csv export"), []);
    assert.equal(calls.length, 1);
    assert.equal((await index.index(tickets)).indexed, 1);
    assert.equal(calls[1].model, "replacement");
    assert.equal((await index.search("csv export"))?.[0].ticketId, 1);
  } finally {
    close();
  }
});

test("a near-duplicate is flagged and a different ticket is not", async () => {
  const { db, index, close } = setup();
  try {
    createTicket(db, { title: "Export the report as CSV", type: "task" });
    createTicket(db, { title: "CSV export for the report page", type: "task" });
    createTicket(db, { title: "Password reset is broken", type: "task" });
    const read = () => db.prepare("SELECT id, title, kind, raw_requirement, specification FROM tickets").all();
    await index.index(read());

    const duplicates = await index.similarTo(read().find((ticket: any) => ticket.id === 2));
    assert.deepEqual(
      duplicates?.map((match: any) => match.ticketId),
      [1],
    );

    const unrelated = await index.similarTo(read().find((ticket: any) => ticket.id === 3));
    assert.deepEqual(unrelated, []);
  } finally {
    close();
  }
});

test("without an embedding model the index says so instead of guessing", async () => {
  const { db, index, close } = setup({ withModel: false });
  try {
    assert.equal(index.available(), false);
    assert.equal(await index.search("anything"), null, "null is the signal to fall back to lexical search");
    assert.deepEqual(await index.index([{ id: 1, title: "x" }]), {
      indexed: 0,
      skipped: 1,
      available: false,
    });
    assert.equal(await index.similarTo({ id: 1, title: "x" }), null);
  } finally {
    close();
  }
});

test("cosine and ticket text behave at the edges", () => {
  assert.equal(cosine([1, 0], [1, 0]), 1);
  assert.equal(cosine([1, 0], [0, 1]), 0);
  assert.equal(cosine([0, 0], [1, 1]), 0, "a zero vector matches nothing rather than dividing by zero");
  assert.equal(cosine([1, 2, 3], [1, 2]), 0, "vectors of different lengths are not comparable");
  assert.equal(ticketText({ title: "A", specification: "B", raw_requirement: "C" }), "A\nC\nB");
  assert.equal(ticketText({}), "");
});
