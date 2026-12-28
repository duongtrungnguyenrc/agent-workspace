import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const [output, profile, mode, extra] = process.argv.slice(2);
assert(
  output &&
    ["clean", "dense-resolved", "dense-unresolved"].includes(profile) &&
    (!mode || ["--behavioral", "--intake", "--planning"].includes(mode)) &&
    !extra,
  "Usage: node benchmark/run-retrieval.mjs <fresh-output-directory> <clean|dense-resolved|dense-unresolved> [--behavioral|--intake|--planning]",
);
const root = resolve(output);
const expander = fileURLToPath(new URL("./expand-seed.mjs", import.meta.url));
const server = fileURLToPath(new URL("../sdd-space/sdd/mcp.mjs", import.meta.url));
const require = createRequire(server);
const { Client } = await import(pathToFileURL(require.resolve("@modelcontextprotocol/sdk/client/index.js")));
const { StdioClientTransport } = await import(
  pathToFileURL(require.resolve("@modelcontextprotocol/sdk/client/stdio.js"))
);
const expansion = spawnSync(process.execPath, [expander, profile], { encoding: "utf8" });
assert.equal(expansion.status, 0, expansion.stderr || expansion.error?.message);
const { actions } = JSON.parse(expansion.stdout);
mkdirSync(root);
const workspace = join(root, "workspace");
const home = join(root, "home");
mkdirSync(workspace);
mkdirSync(home);
const db = join(workspace, "workspace.sqlite");

let seq = 0;
async function withClient(phase, workflow, run) {
  const client = new Client({ name: `benchmark-${phase}`, version: "1.0.0" });
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: [server, "--workspace"],
      cwd: workspace,
      env: {
        PATH: process.env.PATH,
        HOME: home,
        NODE_NO_WARNINGS: "1",
        SDD_WORKSPACE: workspace,
        SDD_DB: db,
        SDD_AGENT_WORKFLOW: workflow,
      },
    }),
  );
  try {
    return await run(async (name, args) => {
      const response = await client.callTool({ name, arguments: args });
      appendFileSync(
        join(root, "trace.ndjson"),
        `${JSON.stringify({ seq: ++seq, phase, name, arguments: args, response })}\n`,
      );
      const text = response.content[0].text;
      const error = response.isError === true;
      return { seq, bytes: Buffer.byteLength(text), error, data: error ? { errorText: text } : JSON.parse(text) };
    });
  } finally {
    await client.close();
  }
}

const tickets = new Map();
const revisions = new Map();
const snapshots = new Map();
function resolveRef(ref) {
  if (typeof ref !== "object") return ref;
  const id = ref.ticket
    ? tickets.get(ref.ticket)
    : revisions.get(ref.revision ?? ref.owner_of_revision)?.[ref.revision ? "revisionId" : "ticketId"];
  assert(Number.isInteger(id), `Unresolved seed reference: ${JSON.stringify(ref)}`);
  return id;
}

await withClient("seed", "work", async (call) => {
  for (const action of actions) {
    const args = Object.fromEntries(Object.entries(action.input).map(([key, ref]) => [key, resolveRef(ref)]));
    const result = await call(action.tool, args);
    assert(!result.error, `${action.tool} failed at trace seq ${result.seq}: ${JSON.stringify(result.data)}`);
    if (action.key) tickets.set(action.key, result.data.id);
    if (action.revision) {
      const ticketId = result.data.id ?? args.id;
      const revisionId = result.data.knowledge_revisions[0].revision_id;
      assert(Number.isInteger(ticketId) && Number.isInteger(revisionId));
      snapshots.set(revisionId, result.data.knowledge_revisions[0]);
      revisions.set(action.revision, { ticketId, revisionId });
    }
  }
});
writeFileSync(
  join(root, "seed-map.json"),
  JSON.stringify({ tickets: Object.fromEntries(tickets), revisions: Object.fromEntries(revisions) }),
);

const feature = tickets.get("margin.home");
// The seeded supersedes edge is an agent proposal. Confirm it through the local operator path.
if (profile === "dense-resolved") {
  const cli = fileURLToPath(new URL("../sdd-space/cli/sdd.mjs", import.meta.url));
  const invoke = (command, ...args) => {
    const result = spawnSync(process.execPath, [cli, "ticket", command, String(feature), ...args, "--json"], {
      cwd: workspace,
      env: { PATH: process.env.PATH, HOME: home, SDD_WORKSPACE: workspace, SDD_DB: db },
      encoding: "utf8",
    });
    assert.equal(result.status, 0, result.stderr);
    return JSON.parse(result.stdout);
  };
  const { check } = invoke("search-knowledge", "--query", "layout", "--view", "current");
  assert.equal(check.state, "blocked", "agent proposal cannot clear conflict");
  const pair = ["--conflict-id", String(check.conflict_ids[0]), "--scope-digest", check.scope_digest];
  assert.equal(invoke("conflict-context", ...pair).next_offset, null);
  invoke("conflict-assess", ...pair, "--impact", "A carousel conflicts with the responsive article grid");
  invoke(
    "conflict-resolve",
    ...pair,
    "--winner",
    String(revisions.get("layout-v3").revisionId),
    "--reason",
    "Fixture operator approved the grid",
  );
}
const required = ["margin.requirement-v1", "margin.routes-v1", "layout-v3"].map((key) => revisions.get(key).revisionId);
const cases = {
  R01: "Build the public blog homepage article index with responsive articles.",
  R02: "Build Margin's public blog homepage. Use the current workspace decisions and existing article routes.",
  R05: "zxq-bridge-perturbation-8197",
};
const discovery = await withClient("discovery", "read-only", async (call) => {
  const runs = {};
  for (const [id, query] of Object.entries(cases)) {
    const initial = await call("ticket_search", { query, limit: 8 });
    assert(!initial.error, JSON.stringify(initial.data));
    const hits = initial.data.results.map(({ ticket, parent, score }) => ({
      id: ticket.id,
      type: ticket.type,
      parent: parent?.id,
      score,
    }));
    runs[id] = {
      seq: initial.seq,
      bytes: initial.bytes,
      featureRank: hits.findIndex((hit) => hit.id === feature) + 1 || null,
      firstEvidenceRank:
        hits.findIndex(
          (hit) =>
            hit.parent === feature &&
            ["margin.requirement", "margin.routes"].some((key) => tickets.get(key) === hit.id),
        ) + 1 || null,
      hits,
    };
  }
  return runs;
});

const handoff = await withClient("handoff", "read-only", async (call) => {
  // This named-case recipe must derive its scope from search, not the seed map.
  const parents = new Set(
    discovery.R02.hits
      .filter(({ type, parent }) => parent && ["requirement", "decision"].includes(type))
      .map(({ parent }) => parent),
  );
  if (parents.size !== 1) return { status: "needs_clarification", candidateParents: [...parents] };
  const [id] = parents;
  const results = {};
  for (const [label, args] of [
    ["default", { id }],
    ["bounded", { id, max_bytes: 12288, include_siblings: false }],
  ]) {
    const brief = await call("ticket_brief", args);
    assert(!brief.error, JSON.stringify(brief.data));
    const graph = brief.data.branch_context.feature_knowledge;
    const superseded = new Set(
      graph.links.filter((link) => link.link_type === "supersedes").map((link) => link.to.revision_id),
    );
    const current = graph.revisions
      .filter((revision) => revision.current && !superseded.has(revision.revision_id))
      .map(({ revision_id }) => revision_id);
    const matched = required.filter((revision) => current.includes(revision));
    const contradictions = graph.unresolved_contradiction_count;
    assert(Number.isInteger(contradictions), "Missing contradiction count in the brief");
    results[label] = {
      seq: brief.seq,
      feature: graph.feature_ticket_id,
      payloadBytes: brief.bytes,
      totalBytes: discovery.R02.bytes + brief.bytes,
      maxBytes: brief.data.manifest.max_bytes,
      usedBytes: brief.data.manifest.used_bytes,
      truncated: brief.data.manifest.truncated,
      contradictions,
      recovered: matched,
      status: contradictions
        ? "blocked_by_conflict"
        : graph.feature_ticket_id === feature && matched.length === required.length
          ? "oracle_met"
          : "incomplete",
    };
  }
  return results;
});

const scoped = await withClient("scoped-probe", "work", async (call) => {
  const result = {};
  for (const [id, query, limit, max_bytes] of [
    ["R03", "article index responsive", 8, 4096],
    ["R03-1KiB", "article index responsive", 8, 1024],
    ["R04", "editorial layout", 8, 4096],
  ]) {
    const first = await call("ticket_knowledge_search", { id: feature, query, limit, max_bytes });
    const { next_call, results = [], truncated, used_bytes } = first.data;
    const entry = {
      seq: first.seq,
      error: first.data.errorText,
      truncated,
      usedBytes: used_bytes,
      revisions: results.map((row) => row.revision_id),
      nextCall: next_call,
    };
    // Parse the published call as data; never evaluate a tool response as JavaScript.
    const hint = next_call?.match(/^ticket_knowledge_search\(\{ (id|ticket_id): (\d+), query: (".*") \}\)$/);
    if (next_call) {
      if (!hint) entry.continuation = { status: "unrecognized" };
      else {
        const next = await call("ticket_knowledge_search", { [hint[1]]: Number(hint[2]), query: JSON.parse(hint[3]) });
        const ids = next.data.results?.map((row) => row.revision_id) ?? [];
        entry.continuation = {
          seq: next.seq,
          status: next.error ? "error" : ids.some((id) => !entry.revisions.includes(id)) ? "advanced" : "no_progress",
          overlap: ids.filter((id) => entry.revisions.includes(id)).length,
          error: next.data.errorText,
        };
      }
    }
    result[id] = entry;
  }
  return result;
});

async function runBehavioral() {
  const input = readFileSync(new URL("./retrieval-cases.json", import.meta.url));
  const fixture = JSON.parse(input);
  const evidence = new Set(["margin.requirement", "margin.routes", "margin.layout"].map((alias) => tickets.get(alias)));
  const gain = (id) => (id === feature ? 3 : evidence.has(id) ? 2 : 0);
  const dcg = (gains) => gains.reduce((sum, value, index) => sum + (2 ** value - 1) / Math.log2(index + 2), 0);
  const ideal = dcg([gain(feature), ...Array.from(evidence, gain)]);
  const runs = await withClient("behavioral", "read-only", async (call) => {
    const results = [];
    for (const [index, entry] of fixture.cases.entries()) {
      const arms = {};
      const order = index % 2 === 0 ? ["untyped", "taskParent"] : ["taskParent", "untyped"];
      for (const arm of order) {
        const response = await call("ticket_search", {
          query: entry.query,
          limit: 8,
          ...(arm === "taskParent" && { parent_for: "task" }),
        });
        assert(!response.error, `${entry.id}/${arm}: ${JSON.stringify(response.data)}`);
        const ids = response.data.results.map(({ ticket }) => ticket.id);
        const suggestion = response.data.parent_suggestion;
        const scored = entry.expectation === "named-feature";
        arms[arm] = {
          seq: response.seq,
          ids,
          bytes: response.bytes,
          returned: ids.length,
          featureRank: entry.expectation === "no-match" ? null : ids.indexOf(feature) + 1 || null,
          firstEvidenceRank:
            entry.expectation === "no-match" ? null : ids.findIndex((id) => evidence.has(id)) + 1 || null,
          evidenceRecallAt8: scored ? new Set(ids.filter((id) => evidence.has(id))).size / evidence.size : null,
          ndcgAt8: scored ? dcg(ids.map(gain)) / ideal : null,
          parentSuggestion: suggestion ? { id: suggestion.ticket_id, confidence: suggestion.confidence } : null,
        };
      }
      results.push({ ...entry, arms });
    }
    return results;
  });
  return { fixture: fixture.version, caseDigest: createHash("sha256").update(input).digest("hex"), cases: runs };
}

async function runIntake() {
  const input = readFileSync(new URL("./retrieval-cases.json", import.meta.url));
  const fixture = JSON.parse(input);
  const cli = fileURLToPath(new URL("../sdd-space/cli/sdd.mjs", import.meta.url));
  const referenceIds = Array.from({ length: 400 }, (_, index) => 9000000 + index);
  const explicitOverflow = {
    id: "explicit-overflow",
    query: `Check ${referenceIds.map((id) => `SDD-${id}`).join(" ")}`,
    expectation: "bounded-explicit-references",
  };
  const env = {
    PATH: process.env.PATH,
    HOME: home,
    NODE_NO_WARNINGS: "1",
    SDD_WORKSPACE: workspace,
    SDD_DB: db,
  };
  function runCli(args, managed, event) {
    const response = spawnSync(process.execPath, [cli, ...args], {
      cwd: workspace,
      env: managed ? { ...env, SDD_AGENT_WORKFLOW: "work" } : env,
      input: event && JSON.stringify(event),
      encoding: "utf8",
      timeout: 15000,
    });
    assert.ifError(response.error);
    appendFileSync(
      join(root, "trace.ndjson"),
      `${JSON.stringify({ seq: ++seq, phase: "intake", args, managed, event, exit: response.status, stdout: response.stdout, stderr: response.stderr })}\n`,
    );
    return response;
  }
  function resume(id) {
    const result = runCli(["agent-intake", "resume", id], true);
    assert.equal(result.status, 0, result.stderr);
    return JSON.parse(result.stdout);
  }
  const heldOut = [
    "Margin magazine: ship the public blog index with the existing links.",
    "Implement responsive cards on the Margin homepage for editorial articles.",
    "Tạo trang chủ Margin hiển thị bài viết tạp chí.",
    "Giữ các liên kết bài viết trên trang chủ blog Margin.",
  ].map((query, index) => ({ id: `held-out-${index + 1}`, query, expectation: "named-feature" }));
  const envelopes = new Map();
  const scores = [...fixture.cases, ...heldOut, explicitOverflow].map(({ id, query, expectation }) => {
    const event = { hook_event_name: "UserPromptSubmit", prompt: query };
    const response = runCli(["agent-hooks", "dispatch", "--harness", "codex"], true, event);
    const sequence = seq;
    assert.equal(response.status, 0, response.stderr || response.error?.message);
    const text = JSON.parse(response.stdout).hookSpecificOutput.additionalContext;
    const envelope = JSON.parse(text);
    envelopes.set(id, envelope);
    const candidates = envelope.candidates.map(({ id }) => id);
    const bound = Object.hasOwn(envelope, "ticket_id");
    const bytes = Buffer.byteLength(text);
    const featureRank = candidates.indexOf(feature) + 1 || null;
    const expectedAction = expectation === "no-match" ? "request-scope" : "confirm-scope";
    return {
      id,
      seq: sequence,
      candidates,
      featureRank,
      bytes,
      bound,
      candidateCount: envelope.candidate_count ?? candidates.length,
      evidenceDelivered: Object.hasOwn(envelope, "context"),
      decision: envelope.decision ?? null,
      pass:
        !bound &&
        !Object.hasOwn(envelope, "context") &&
        bytes <= 4096 &&
        candidates.length <= 5 &&
        new Set(candidates).size === candidates.length &&
        envelope.decision?.version === 1 &&
        envelope.decision?.stage === "scope-pending" &&
        envelope.decision.action === expectedAction &&
        (expectation !== "named-feature" || featureRank !== null) &&
        (expectation !== "no-match" || candidates.length === 0) &&
        (expectation !== "bounded-explicit-references" ||
          (envelope.candidate_count === referenceIds.length &&
            candidates.length === 5 &&
            candidates.every((candidate, index) => candidate === referenceIds[index]))),
    };
  });
  const selected = envelopes.get("named-reference");
  if (!selected.intake_id) return { scores, recovery: null };
  const other = envelopes.get("no-match");
  const same = (left, right) => JSON.stringify(left) === JSON.stringify(right);
  const pendingRecovered = same(resume(selected.intake_id), selected);
  const confirm = ["agent-intake", "confirm", selected.intake_id, String(feature)];
  const denied = runCli(confirm, true);
  const managedDenied = denied.status !== 0 && /local user/.test(denied.stderr);
  const deniedUnchanged = same(resume(selected.intake_id), selected);
  const human = runCli(confirm, false);
  const confirmed = human.status === 0 ? JSON.parse(human.stdout) : null;
  const humanConfirmed =
    confirmed?.scope?.id === feature &&
    confirmed.scope.type === "feature" &&
    confirmed.decision?.stage === "scope-confirmed" &&
    !Object.hasOwn(confirmed, "ticket_id");
  const confirmedRecovered = humanConfirmed && same(resume(selected.intake_id), confirmed);
  const repeat = runCli(confirm, false);
  const replayUnchanged = repeat.status === 0 && humanConfirmed && same(JSON.parse(repeat.stdout), confirmed);
  const independent = selected.intake_id !== other.intake_id && same(resume(other.intake_id), other);
  const checks = {
    pendingRecovered,
    managedDenied,
    deniedUnchanged,
    humanConfirmed,
    confirmedRecovered,
    replayUnchanged,
    independent,
  };
  const taskId = await withClient("explicit", "work", async (call) => {
    const result = await call("ticket_create", { type: "task", title: "Explicit fixture", parent_id: feature });
    assert.ok(!result.error);
    return result.data.id;
  });
  const explicit = [
    ["task", `Build SDD-${taskId}`, taskId, profile === "dense-unresolved" ? "resolve-conflict" : "load-planning-context"],
    ["feature", `Build SDD-${feature}`, feature, "select-task"],
    ["unknown", "Build SDD-99999999 Margin homepage", null, "request-scope"],
    ["multiple", `Check SDD-${taskId} and SDD-${feature}`, null, "confirm-scope"],
  ].map(([id, prompt, expectedId, action]) => {
    const result = runCli(["agent-hooks", "dispatch", "--harness", "codex"], true, {
      hook_event_name: "UserPromptSubmit",
      prompt,
    });
    const text =
      result.status === 0 && result.stdout ? JSON.parse(result.stdout).hookSpecificOutput.additionalContext : "";
    const envelope = text ? JSON.parse(text) : {};
    const bytes = Buffer.byteLength(text);
    const pass =
      result.status === 0 &&
      bytes <= 4096 &&
      envelope.decision?.action === action &&
      envelope.decision.version === 1 &&
      (envelope.scope?.id ?? null) === expectedId &&
      envelope.ticket_id === (id === "task" ? taskId : undefined) &&
      (id !== "unknown" || envelope.candidates?.length === 0) &&
      (id !== "multiple" ||
        JSON.stringify(envelope.candidates.map((row) => row.id)) === JSON.stringify([taskId, feature]));
    return { id, seq, bytes, pass };
  });
  scores.push(...explicit);
  return { scores, recovery: { ...checks, pass: Object.values(checks).every(Boolean) } };
}

async function runPlanning() {
  const cli = fileURLToPath(new URL("../sdd-space/cli/sdd.mjs", import.meta.url));
  const env = { PATH: process.env.PATH, HOME: home, NODE_NO_WARNINGS: "1", SDD_WORKSPACE: workspace, SDD_DB: db };
  const git = (...args) => {
    const result = spawnSync(
      "git",
      ["-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "-c", "commit.gpgSign=false", ...args],
      {
        cwd: workspace,
        env,
        encoding: "utf8",
      },
    );
    assert.equal(result.status, 0, result.stderr || result.error?.message);
  };
  git("init", "-q");
  const path = "articles.mjs";
  const sourcePrefix = "//" + "x".repeat(9000);
  const source = (tail) => writeFileSync(join(workspace, path), sourcePrefix + tail);
  source("A");
  git("add", path);
  git("commit", "-qm", "seed tracked source");
  const checks = {};
  const envelopeBytes = [];
  const contains = (response, pattern) => response.error && pattern.test(response.data.errorText);
  return withClient("planning", "work", async (call) => {
    const ok = async (name, input) => {
      const result = await call(name, input);
      assert(!result.error, `${name} at trace seq ${result.seq}: ${JSON.stringify(result.data)}`);
      return result.data;
    };
    const { id } = await ok("ticket_create", { parent_id: feature, type: "task", title: "Build Margin article grid" });
    const plan = {
      id,
      specification: "Render article routes in editorial order",
      execution_plan: "- [ ] Verify editorial order",
    };
    const context = async (after_event_id) => {
      const result = await call("ticket_planning_context", { id, query: "article grid", path, after_event_id });
      envelopeBytes.push(result.bytes);
      return result;
    };
    const collect = async (first) => {
      const text = new Map();
      const references = new Map();
      let page = first;
      const seen = new Set();
      while (page.data.planning_evidence) {
        const evidence = page.data.planning_evidence;
        for (const row of evidence.graph_revisions) references.set(row.revision_id, row.ticket_id);
        for (const part of evidence.documents ?? []) {
          const previous = text.get(part.revision_id) ?? "";
          assert.equal(part.offset, previous.length);
          assert.ok(part.text.length > 0);
          assert.equal(part.ticket_id, references.get(part.revision_id));
          text.set(part.revision_id, previous + part.text);
        }
        if (evidence.complete !== false) break;
        assert.ok(!seen.has(page.data.event_id) && seen.size < 100 && evidence.documents.length > 0);
        seen.add(page.data.event_id);
        page = await context(page.data.event_id);
        assert.ok(!page.error, JSON.stringify(page.data));
      }
      const matches = (revision) => {
        const expected = snapshots.get(revision);
        return (
          expected &&
          expected.ticket_id === references.get(revision) &&
          JSON.stringify(expected.snapshot) === text.get(revision)
        );
      };
      return {
        references,
        matches,
        text,
        pages: seen.size + 1,
        complete: page.data.planning_evidence?.complete === true,
      };
    };
    const approve = (target = id) => {
      const args = ["ticket", "approve", String(target), "--json"];
      const result = spawnSync(process.execPath, [cli, ...args], { cwd: workspace, env, encoding: "utf8" });
      assert.equal(result.signal, null, result.error?.message);
      appendFileSync(
        join(root, "trace.ndjson"),
        `${JSON.stringify({ seq: ++seq, phase: "planning", args, status: result.status, stdout: result.stdout, stderr: result.stderr })}\n`,
      );
      return result;
    };
    const unmodified = async () => {
      const state = await ok("ticket_get", { id });
      return !state.user_reviewed && !state.specification && !state.execution_plan;
    };
    if (profile !== "dense-unresolved") {
      checks.missingDenied = contains(await call("ticket_update", plan), /planning context/i) && (await unmodified());
    }
    let large;
    if (profile !== "dense-unresolved") {
      const extra = await ok("ticket_create", {
        type: "decision",
        parent_id: feature,
        title: "Long layout note",
        raw_requirement: "Bố cục 📚".repeat(1200),
      });
      large = extra.knowledge_revisions[0];
      snapshots.set(large.revision_id, large);
    }
    const first = await context();
    let exactDocuments = 0;
    let pages = 0;
    let exactRequiredFound = 0;
    let returnedRevisions = 0;
    if (profile === "dense-unresolved") {
      checks.conflictDeliveryDenied = contains(first, /unresolved.*conflict/i);
      checks.conflictWriteDenied =
        contains(await call("ticket_update", plan), /unresolved.*conflict/i) && (await unmodified());
      const result = approve();
      checks.conflictApprovalDenied =
        result.status !== 0 && /unresolved.*conflict/i.test(result.stderr) && (await unmodified());
    } else {
      const partial = first.data.planning_evidence?.complete === false;
      checks.incompleteWriteDenied =
        partial && contains(await call("ticket_update", plan), /incomplete/i) && (await unmodified());
      const batch = await collect(first);
      const found = batch.references;
      pages = batch.pages;
      exactDocuments = required.filter(batch.matches).length;
      checks.documents =
        batch.complete &&
        exactDocuments === required.length &&
        batch.matches(large.revision_id) &&
        [...found.keys()].every(batch.matches) &&
        [...revisions]
          .filter(([key]) => key.startsWith("margin.backlog."))
          .every(([, ref]) => batch.matches(ref.revisionId));
      checks.replayDenied = partial && contains(await context(first.data.event_id), /continuation/i);
      const probe = await ok("ticket_create", { type: "task", title: "Tail probe" });
      const start = await call("ticket_planning_context", { id: probe.id, query: "article grid", path });
      envelopeBytes.push(start.bytes);
      assert.ok(!start.error);
      source("B");
      checks.tailWriteDenied =
        contains(await call("ticket_update", { ...plan, id: probe.id }), /tracked source changed/i) &&
        !(await ok("ticket_get", { id: probe.id })).execution_plan;
      source("A");
      exactRequiredFound = required.filter((revision) => found.has(revision)).length;
      returnedRevisions = found.size;
      checks.exactRequired = exactRequiredFound === required.length;
      const routesId = tickets.get("margin.routes");
      await ok("ticket_update", {
        id: routesId,
        raw_requirement: "Updated benchmark routes decision",
        revision_reason: "Benchmark stale evidence",
      });
      checks.staleGraphDenied =
        contains(await call("ticket_update", plan), /graph evidence changed/i) && (await unmodified());
      const fresh = await collect(await context());
      checks.assessmentRequired = contains(await call("ticket_update", plan), /conflict assessment/i);
      const checksForPlan = [...fresh.references].map(([revision_id, ticketId]) => ({
        revision_id,
        field: "raw_requirement",
        quote: JSON.parse(fresh.text.get(revision_id)).raw_requirement.slice(0, 30),
        proposal_quote: plan.specification,
        outcome: "compatible",
        reason: "Rendering order preserves the requirement in SDD-" + ticketId + " for the article grid",
      }));
      await ok("ticket_conflict_assess", { ...plan, checks: checksForPlan });
      checks.refreshAllowsWrite = !(await call("ticket_update", plan)).error;
      const pending = approve();
      checks.planInvalidatesEvidence = pending.status !== 0 && /planning context/i.test(pending.stderr);
      const afterPlan = await context();
      checks.incompleteApprovalDenied =
        afterPlan.data.planning_evidence?.complete === false &&
        /incomplete/i.test(approve().stderr) &&
        !(await ok("ticket_get", { id })).user_reviewed;
      await collect(afterPlan);
      git("commit", "--allow-empty", "-qm", "move tracked HEAD");
      const stale = approve();
      checks.staleHeadDenied =
        stale.status !== 0 &&
        /tracked source changed/i.test(stale.stderr) &&
        !(await ok("ticket_get", { id })).user_reviewed;
      await collect(await context());
      checks.refreshAllowsApproval = approve().status === 0 && (await ok("ticket_get", { id })).user_reviewed === true;

      // Isolate approval from both the write probe and the successful recovery path.
      const approvalProbe = await ok("ticket_create", { type: "task", title: "Approval probe" });
      const probeInput = { id: approvalProbe.id, query: "article grid", path };
      for (const phase of ["write", "approve"]) {
        const loaded = await call("ticket_planning_context", probeInput);
        envelopeBytes.push(loaded.bytes);
        assert.ok(!loaded.error);
        if (phase === "write") await ok("ticket_update", { ...plan, id: approvalProbe.id });
      }
      source("C");
      const changed = approve(approvalProbe.id);
      checks.tailApprovalDenied =
        changed.status !== 0 &&
        /tracked source changed/i.test(changed.stderr) &&
        !(await ok("ticket_get", { id: approvalProbe.id })).user_reviewed;
      source("A");
    }
    const peakBytes = Math.max(...envelopeBytes);
    checks.envelopeCap = peakBytes <= 12288;
    return { checks, exactRequiredFound, returnedRevisions, exactDocuments, pages, peakBytes };
  });
}

const intakeRun = mode === "--intake" ? await runIntake() : null;
const summary = {
  profile,
  seedActions: actions.length,
  node: process.version,
  feature,
  required,
  discovery,
  handoff,
  scoped,
  ...(mode === "--behavioral" && { behavioral: await runBehavioral() }),
  ...(mode === "--planning" && { planning: await runPlanning() }),
  ...(intakeRun && { intake: intakeRun.scores, intakeRecovery: intakeRun.recovery }),
};
writeFileSync(join(root, "results.json"), `${JSON.stringify(summary, null, 2)}\n`);
console.log(JSON.stringify(summary));
