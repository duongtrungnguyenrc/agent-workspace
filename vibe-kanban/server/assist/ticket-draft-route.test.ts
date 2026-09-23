import assert from "node:assert/strict";
import test from "node:test";
import express from "express";
import { createAssistRouter } from "./router.ts";
import { handleHttpError } from "../http.ts";

/** Mounts the assist routes over a stubbed model, so the wiring is tested without spending anything. */
async function serve(ask: (input: any) => Promise<any>) {
  const app = express();
  app.use(express.json());
  app.use(
    "/api",
    createAssistRouter(
      { ask, available: () => true } as any,
      {
        db: {},
        embeddings: {},
        ticket: () => ({}),
        workspaceRoot: () => "/tmp",
        workflow: () => null,
      } as any,
    ),
  );
  // The same handler the real server mounts, so a thrown error is answered the way it is in production.
  app.use(handleHttpError);
  const server = app.listen(0);
  await new Promise((resolve) => server.once("listening", resolve));
  const { port } = server.address() as any;
  return {
    async draft(body: unknown) {
      const response = await fetch(
        `http://127.0.0.1:${port}/api/assist/ticket-draft`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body),
        },
      );
      return { status: response.status, body: await response.json() };
    },
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

const request = {
  request: "the CSV export times out for accounts over 50k rows",
  types: ["group", "feature", "task"],
  kinds: ["bugfix", "chore"],
};

test("a drafted ticket comes back as fields the composer can fill itself in with", async () => {
  const asked: any[] = [];
  const api = await serve(async (input) => {
    asked.push(input);
    return {
      modelId: "gpt-x",
      json: {
        title: "Stream the CSV export",
        type: "task",
        kind: "bugfix",
        raw_requirement: "export times out over 50k rows",
        specification: "## Context\nBig accounts time out.",
        execution_plan: "- [ ] stream the rows",
      },
    };
  });
  try {
    const { status, body } = await api.draft(request);
    assert.equal(status, 200);
    assert.deepEqual(body, {
      title: "Stream the CSV export",
      type: "task",
      kind: "bugfix",
      raw_requirement: "export times out over 50k rows",
      specification: "## Context\nBig accounts time out.",
      execution_plan: "- [ ] stream the rows",
      modelId: "gpt-x",
    });
    // The request and the workspace's own vocabulary are what the model is asked about.
    assert.match(asked[0].prompt, /CSV export times out/);
    assert.match(asked[0].prompt, /bugfix, chore/);
    assert.equal(asked[0].expectJson, true);
  } finally {
    await api.close();
  }
});

test("nothing is created: the route only answers", async () => {
  const api = await serve(async () => ({
    modelId: "m",
    json: { title: "A ticket", type: "task" },
  }));
  try {
    const { body } = await api.draft(request);
    // No id comes back, because no ticket exists yet — a person still has to submit the form.
    assert.equal("id" in body, false);
    assert.equal(body.title, "A ticket");
  } finally {
    await api.close();
  }
});

test("a request with nothing in it is refused before a model is asked", async () => {
  let asked = 0;
  const api = await serve(async () => {
    asked += 1;
    return { modelId: "m", json: {} };
  });
  try {
    const { status, body } = await api.draft({ request: "   " });
    assert.equal(status, 400);
    assert.match(body.error, /say what the ticket should be about/);
    assert.equal(asked, 0);
  } finally {
    await api.close();
  }
});

test("an answer the form cannot use says so rather than filling it with nonsense", async () => {
  const api = await serve(async () => ({
    modelId: "m",
    json: { type: "task" },
  }));
  try {
    const { status, body } = await api.draft(request);
    assert.equal(status, 502);
    assert.match(body.error, /did not answer in the shape/);
  } finally {
    await api.close();
  }
});

test("a workspace with no model configured says that, not something vaguer", async () => {
  const api = await serve(async () => {
    throw Object.assign(
      new Error(
        "no model is configured, so the workspace cannot ask one anything",
      ),
      { code: "assist_unavailable" },
    );
  });
  try {
    const { body } = await api.draft(request);
    assert.match(body.error, /no model is configured/);
  } finally {
    await api.close();
  }
});
