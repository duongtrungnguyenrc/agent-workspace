import assert from "node:assert/strict";
import { spawn, execFileSync } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { createRequire } from "node:module";

const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_PATH || "playwright");
const root = mkdtempSync(join(tmpdir(), "runtime-ui-"));
const cli = fileURLToPath(new URL("../sdd-space/cli/sdd.mjs", import.meta.url));
const env = {
  PATH: process.env.PATH,
  HOME: root,
  SDD_WORKSPACE: root,
  SDD_AGENT_WORKFLOW: "work",
  SDD_DB: join(root, "work.sqlite"),
  NODE_NO_WARNINGS: "1",
};
const serve = port => spawn(process.execPath, [cli, "serve", "--host", "127.0.0.1", "--port",port], {
  cwd: root,
  env,
  stdio: ["ignore", "pipe", "inherit"],
});
let server=serve("0");
async function stop(){
  if(server.exitCode !== null || server.signalCode !== null) return;
  const closed=once(server,"close");
  server.kill();
  await closed;
}
let browser, db;
try {
  const url = await new Promise((resolve, reject) => {
    server.stdout.on("data", (chunk) => {
      const match = String(chunk).match(/http:\/\/127.0.0.1:\d+/);
      if (match) resolve(match[0]);
    });
    server.once("exit", () => reject(new Error("server exited")));
  });
  db = new DatabaseSync(env.SDD_DB);
  browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.setDefaultTimeout(10000);
  await page.goto(url + "/runtime");
  await page.getByText("Waiting for runtime events").waitFor();
  const feed = page.getByRole("list", { name: "Runtime events" });
  const rows = feed.getByRole("listitem");
  const first = rows.first();
  const reply = execFileSync(process.execPath, [cli, "agent-hooks", "dispatch", "--harness", "antigravity"], {
    cwd: root,
    env,
    input: JSON.stringify({
      hookEventName: "PreInvocation",
      invocationNum: 0,
      lastUserInput: "private sample",
      conversationId: "private-key",
    }),
  });
  await first.getByText("antigravity", { exact: true }).waitFor();
  assert(!/private/.test(await feed.innerText()));
  const toggle = first.getByRole("button").first();
  assert.equal(await toggle.getAttribute("aria-expanded"), "false");
  await toggle.click();
  await first.locator("pre").waitFor();
  if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT + "-inline.png" });
  await first.getByRole("button", { name: "Raw" }).click();
  await first.locator("pre").waitFor();
  assert.deepEqual(JSON.parse(await first.locator("pre").innerText()), JSON.parse(reply));
  assert.equal(await page.getByRole("dialog").count(), 0);
  await toggle.click();
  await page.getByText("Live", { exact: true }).waitFor();
  const insert = db.prepare(
    "INSERT INTO runtime_logs(source,event,ticket_id,outcome,action,duration_ms) VALUES(?,?,?,?,?,?)",
  );
  const emit = (i) =>
    insert.run(
      i % 2 ? "codex" : "mcp",
      i % 2 ? "before-action" : "ticket_update",
      i,
      i % 7 === 0 ? "denied" : "ok",
      i % 2 ? "update-step" : null,
      i % 49,
    );
  const burst = (start, n) => {
    db.exec("BEGIN IMMEDIATE");
    for (let i = start; i < start + n; i++) emit(i);
    db.exec("COMMIT");
  };
  const start = performance.now();
  burst(1, 12000);
  const writeMs = performance.now() - start;
  const waitFirst = (i) =>
    page.waitForFunction((n) => document.querySelector("[role=listitem]")?.textContent.includes("SDD-" + n), i);
  await waitFirst(12000);
  const burstMs = performance.now() - start;
  assert.equal(db.prepare("SELECT count(*) n FROM runtime_logs").get().n, 10000);
  assert.equal(await first.getAttribute("aria-setsize"), "2000");
  const counts = [await rows.count()];
  if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT + ".png" });
  await feed.evaluate((el) => (el.scrollTop = 48000));
  await rows.filter({ hasText: "SDD-11000" }).first().waitFor();
  counts.push(await rows.count());
  await feed.evaluate((el) => (el.scrollTop = el.scrollHeight));
  await rows.filter({ hasText: "SDD-10001" }).first().waitFor();
  counts.push(await rows.count());
  assert(Math.max(...counts) <= 40);
  emit(12001);
  await page.waitForTimeout(650);
  assert((await rows.last().textContent()).includes("SDD-10001"));
  await page.getByRole("button", { name: "Resume" }).click();
  await waitFirst(12001);
  await page.getByLabel("Source", { exact: true }).selectOption("codex");
  await page.getByLabel("Outcome", { exact: true }).selectOption("denied");
  const search = page.getByLabel("Search logs");
  await search.fill("SDD-11991");
  await waitFirst(11991);
  assert.equal(await rows.count(), 1);
  await first.getByRole("button").click();
  await page.getByRole("link", { name: "Open SDD-11991" }).waitFor();
  await first.getByText("No output was recorded for this event.").waitFor();
  await page.keyboard.press("Escape");
  assert.equal(await toggle.getAttribute("aria-expanded"), "false");
  await search.fill("");
  await page.getByLabel("Source", { exact: true }).selectOption("");
  await page.getByLabel("Outcome", { exact: true }).selectOption("");
  await waitFirst(12001);
  const times = [];
  for (let i = 12002; i <= 12012; i++) {
    const t = performance.now();
    emit(i);
    await waitFirst(i);
    if (i > 12002) times.push(performance.now() - t);
  }
  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForTimeout(200);
  if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT + "-mobile.png" });
  assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  const footer = await page.locator("section footer").last().boundingBox();
  assert(footer.y + footer.height <= 844, "runtime footer falls below the mobile viewport");
  const large = { text: "output".repeat(6000) + " end-marker" };
  db.prepare("UPDATE runtime_logs SET output = ? WHERE id = (SELECT max(id) FROM runtime_logs)").run(JSON.stringify(large));
  await toggle.click();
  await first.locator("pre").waitFor();
  assert((await first.locator("pre").innerText()).includes("end-marker"));
  assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  assert(await first.locator("pre").evaluate((el) => {
    el.scrollTop = el.scrollHeight;
    return el.scrollTop > 0 && el.scrollTop + el.clientHeight >= el.scrollHeight - 1;
  }));
  const next = await rows.nth(1).boundingBox();
  const panel = await first.getByRole("region").boundingBox();
  assert(Math.abs(next.y - panel.y - panel.height) < 1);
  if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT + "-expanded-mobile.png" });
  await feed.evaluate((el) => (el.scrollTop = el.scrollHeight));
  const last = rows.filter({ hasText: "SDD-10013" }).last();
  await last.getByRole("button").click();
  await last.getByRole("region").waitFor();
  await page.waitForFunction(() => {
    const list = document.querySelector('[aria-label="Runtime events"]');
    return list.scrollTop + list.clientHeight >= list.scrollHeight - 1;
  });
  assert(await rows.count() <= 40);
  await page.getByRole("button", { name: "Resume" }).click();
  await page.getByText("Live", { exact: true }).waitFor();
  await stop();
  await page.getByText("Reconnecting",{exact:true}).waitFor();
  emit(12013);
  server=serve(new URL(url).port);
  await waitFirst(12013);
  await page.getByText("Live",{exact:true}).waitFor();
  emit(12014);
  await waitFirst(12014);
  assert.deepEqual(errors, []);
  console.log(JSON.stringify({ browser: browser.version(), counts, writeMs, burstMs, times, p95: Math.max(...times) }));
  assert(Math.max(...times) < 1500);
} finally {
  await browser?.close();
  db?.close();
  await stop();
  rmSync(root, { recursive: true, force: true });
}
