import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openWorkspaceDatabase } from "../sdd-space/sdd/persistence/workspace-database.ts";
import { ticketKnowledgeSearch } from "../sdd-space/tickets/application/ticket-service.mjs";
const cli = fileURLToPath(new URL("../sdd-space/cli/sdd.mjs", import.meta.url));
const server = fileURLToPath(new URL("../sdd-space/sdd/mcp.mjs", import.meta.url));
const require = createRequire(server);
const { Client } = await import(require.resolve("@modelcontextprotocol/sdk/client/index.js"));
const { StdioClientTransport } = await import(require.resolve("@modelcontextprotocol/sdk/client/stdio.js"));
const results = [];
const profiles = ["clean", "dense-resolved", "dense-unresolved"];
for (const profile of profiles) {
  const root = mkdtempSync(join(tmpdir(), "current-graph-"));
  const env = {
    PATH: process.env.PATH,
    HOME: root,
    SDD_WORKSPACE: root,
    SDD_DB: join(root, "workspace.sqlite"),
    NODE_NO_WARNINGS: "1",
  };
  const client = new Client({ name: "rt33", version: "1" });
  try {
    await client.connect(
      new StdioClientTransport({ command: process.execPath, args: [server, "--workspace"], cwd: root, env }),
    );
    const call = async (name, args) => {
      const r = await client.callTool({ name, arguments: args });
      assert(!r.isError, r.content[0].text);
      return r.content[0].text;
    };
    const { actions } = JSON.parse(
      execFileSync(process.execPath, [fileURLToPath(new URL("./expand-seed.mjs", import.meta.url)), profile]),
    );
    const ids = {},
      rev = {};
    for (const { tool, input, key, revision } of actions) {
      const args = Object.fromEntries(
        Object.entries(input).map(([k, v]) => [
          k,
          typeof v !== "object"
            ? v
            : v.ticket
              ? ids[v.ticket]
              : v.revision
                ? rev[v.revision].revision_id
                : rev[v.owner_of_revision].ticket_id,
        ]),
      );
      const r = JSON.parse(await call(tool, args));
      if (key) ids[key] = r.id;
      if (revision) rev[revision] = r.knowledge_revisions[0];
    }
    const id = ids["margin.home"];
    const search = (query, view = "current", limit = 8) =>
      call("ticket_knowledge_search", { id, query, view, limit, max_bytes: 4096 });
    const probe = await search("zxqnever", "current", 1);
    const before = JSON.parse(probe);
    assert.equal(before.check.state, profile === "clean" ? "clear" : "blocked");
    assert.equal(before.heads.length, 0);
    const investigation = [];
    if (profile !== "clean") {
      const key = before.next.arguments;
      investigation.push(await call(before.next.tool, key));
      const page = JSON.parse(investigation[0]);
      assert.equal(page.next_offset, null);
      assert.deepEqual(page.endpoints, [rev["carousel-v1"].revision_id, rev["layout-v3"].revision_id]);
      investigation.push(
        await call("ticket_conflict_assess", { ...key, impact: "The single carousel conflicts with the grid." }),
      );
      if (profile === "dense-resolved") {
        execFileSync(
          process.execPath,
          [
            cli,
            "ticket",
            "conflict-resolve",
            String(id),
            "--scope-digest",
            key.scope_digest,
            "--conflict-id",
            String(key.conflict_id),
            "--winner",
            String(rev["layout-v3"].revision_id),
            "--reason",
            "Operator selected responsive layout",
          ],
          { env, cwd: root },
        );
      }
    }
    const expected = profile === "dense-unresolved" ? "blocked" : "clear";
    if (investigation.length) investigation.unshift(probe);
    const pair = { profile, investigation, history: [], current: [], times: { history: [], current: [] } };
    for (const view of ["history", "current"]) {
      for (const query of ["editorial layout", "Existing article routes", "Navy"]) {
        const response = await search(query, view);
        const data = JSON.parse(response);
        if (view === "history" && query !== "Navy")
          assert(
            data.results.some(
              (r) => r.revision_id === rev[query === "editorial layout" ? "layout-v3" : "margin.routes-v1"].revision_id,
            ),
          );
        if (view === "current") {
          assert.equal(data.check.state, expected);
          assert.ok(Buffer.byteLength(response) <= 4096);
          assert.doesNotMatch(response, /Navy|ivory|source_snapshot/);
          if (query === "Navy") assert.equal(data.heads.length, 0);
          else
            assert.equal(
              data.heads[0].revision_id,
              rev[query === "editorial layout" ? "layout-v3" : "margin.routes-v1"].revision_id,
            );
        }
        pair[view].push(response);
      }
      pair[view].push(await call("ticket_brief", { id, view, max_bytes: 8192 }));
    }
    for (let i = -5; i < 30; i++)
      for (const view of i % 2 ? ["current", "history"] : ["history", "current"]) {
        const start = performance.now();
        await search("editorial layout", view);
        if (i >= 0) pair.times[view].push(performance.now() - start);
      }
    const broad = JSON.parse(await search("article index responsive"));
    assert.equal(broad.check.state, expected);
    if (expected === "clear")
      for (const key of ["margin.requirement-v1", "layout-v3", "margin.routes-v1"])
        assert.ok(
          broad.heads.some((r) => r.revision_id === rev[key].revision_id),
          key,
        );
    if (expected === "clear") {
      const git = (...args) => execFileSync("git", args, { cwd: root, env });
      git("init", "-q");
      writeFileSync(join(root, "grid.js"), "export const columns = 3;");
      git("add", "grid.js");
      git("-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "commit", "-qm", "fixture");
      pair.planning = {};
      for (const view of ["history", "current"]) {
        const file = join(root, view + ".sqlite");
        const source = openWorkspaceDatabase(env.SDD_DB);
        try {
          source.prepare("VACUUM INTO ?").run(file);
        } finally {
          source.close();
        }
        const session = new Client({ name: "planning", version: "1" });
        const local = { ...env, SDD_DB: file };
        const trace = (pair.planning[view] = []);
        try {
          await session.connect(
            new StdioClientTransport({
              command: process.execPath,
              args: [server, "--workspace"],
              cwd: root,
              env: { ...local, SDD_AGENT_WORKFLOW: "work", SDD_AGENT_CONTEXT: view },
            }),
          );
          const invoke = async (name, args) => {
            const result = await session.callTool({ name, arguments: args });
            const text = result.content[0].text;
            assert(!result.isError, name + " " + text);
            trace.push({ name, text, args: JSON.stringify(args) });
            return JSON.parse(text);
          };
          const draft = await invoke("ticket_create", {
            parent_id: id,
            type: "task",
            title: "Build Margin article grid",
          });
          const plan = {
            id: draft.id,
            specification: "Keep existing article routes and render three columns at 960 CSS px and above.",
            execution_plan: "- [ ] Verify routes and grid columns at 959 and 960 CSS px",
          };
          const load = async () => {
            let after_event_id;
            const docs = new Map();
            do {
              const page = await invoke("ticket_planning_context", {
                id: draft.id,
                query: "article grid",
                path: "grid.js",
                after_event_id,
              });
              assert.equal(page.check.state, "clear");
              for (const r of page.planning_evidence.documents) {
                const prior = docs.get(r.revision_id) ?? "";
                assert.equal(prior.length, r.offset);
                docs.set(r.revision_id, prior + r.text);
              }
              after_event_id = page.planning_evidence.complete ? null : page.event_id;
              assert(trace.length < 200);
            } while (after_event_id);
            for (const key of ["margin.requirement-v1", "layout-v3", "margin.routes-v1"])
              assert(docs.has(rev[key].revision_id), key);
            return [...docs].map(([revision_id, body]) => ({
              revision_id,
              field: "raw_requirement",
              quote: JSON.parse(body).raw_requirement.slice(0, 30),
              proposal_quote: plan.specification,
              outcome: "compatible",
              reason: "The layout keeps the article routes and breakpoint for revision " + revision_id,
            }));
          };
          await invoke("ticket_conflict_assess", { ...plan, checks: await load() });
          const updated = await invoke("ticket_update", plan);
          if (view === "current") assert(updated.revision_id && !updated.knowledge_revisions);
          else assert(updated.knowledge_revisions);
          await load();
          execFileSync(process.execPath, [cli, "ticket", "approve", String(draft.id), "--json"], {
            cwd: root,
            env: local,
          });
        } finally {
          await session.close();
        }
      }
    }
    results.push(pair);
  } finally {
    await client.close();
    rmSync(root, { force: true, recursive: true });
  }
}
const db = openWorkspaceDatabase(":memory:");
try {
  db.exec(`CREATE TEMP TABLE nums AS WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<1000) SELECT i FROM n;
 INSERT INTO tickets(id,type,title,created_at,updated_at) VALUES(1,'feature','Grid',CURRENT_TIMESTAMP,CURRENT_TIMESTAMP);
 INSERT INTO tickets(id,parent_id,type,title,raw_requirement,created_at,updated_at) SELECT i+1,1,'decision','Lưới '||i,'Giữ ba cột trên máy tính',CURRENT_TIMESTAMP,CURRENT_TIMESTAMP FROM nums;
 INSERT INTO ticket_knowledge_revisions(ticket_id,revision,actor,document,created_at)
 SELECT t.id,n.i,'agent',json_object('title',t.title,'raw_requirement',CASE WHEN n.i=20 THEN t.raw_requirement ELSE 'Retired' END),CURRENT_TIMESTAMP FROM tickets t,nums n WHERE n.i<=20;`);
  const holdout = ticketKnowledgeSearch(db, 1, { view: "current", query: "Lưới 742", limit: 1 });
  assert.equal(holdout.heads[0].id, 743);
  assert.equal(holdout.heads[0].excerpt, "Giữ ba cột trên máy tính");
  assert.deepEqual(ticketKnowledgeSearch(db, 1, { view: "current", query: "Retired" }).heads, []);
  const times = { history: [], current: [] };
  for (let i = -5; i < 30; i++)
    for (const view of ["history", "current"]) {
      const start = performance.now();
      const page = ticketKnowledgeSearch(db, 1, { view, query: "Giữ ba cột", max_bytes: 4096 });
      if (i >= 0) times[view].push(performance.now() - start);
      if (view === "current") {
        assert(page.heads.length && page.heads.every((r) => r.revision === 20));
        assert(Buffer.byteLength(JSON.stringify(page)) <= 4096);
      }
    }
  // Capture actual prepared statements and document parses outside the timed section.
  const audit = {};
  for (const view of ["history", "current"]) {
    const prepare = db.prepare;
    const parse = JSON.parse;
    const statements = new Set();
    let documents = 0;
    try {
      db.prepare = function (sql) {
        statements.add(sql);
        return prepare.call(this, sql);
      };
      JSON.parse = (text, ...args) => {
        if (typeof text === "string" && text.startsWith('{"title":') && text.includes('"raw_requirement":'))
          documents++;
        return parse(text, ...args);
      };
      ticketKnowledgeSearch(db, 1, { view, query: "Giữ ba cột", max_bytes: 4096 });
    } finally {
      JSON.parse = parse;
      db.prepare = prepare;
    }
    const plans = [...statements]
      .filter((sql) => sql.includes("ticket_knowledge_revisions"))
      .map((sql) =>
        db
          .prepare("EXPLAIN QUERY PLAN " + sql)
          .all()
          .map((row) => row.detail),
      );
    assert(plans.length);
    assert.equal(documents, view === "current" ? 0 : 20020);
    audit[view] = { documents, plans };
  }
  results.push({ profile: "scale", times, audit });
} finally {
  db.close();
}
writeFileSync(process.argv[2], JSON.stringify(results));
