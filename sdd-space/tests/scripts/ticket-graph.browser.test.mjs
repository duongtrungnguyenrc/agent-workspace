import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { test } from "node:test";
import { setTimeout as wait } from "node:timers/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const cli = fileURLToPath(new URL("../../cli/sdd.mjs", import.meta.url));
const chromeBinary =
  process.env.SDD_CHROME_BIN ??
  (process.platform === "darwin" ? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" : "chromium");

async function until(fn, description) {
  for (let i = 0; i < 100; i++) {
    const result = await fn();
    if (result) return result;
    await wait(100);
  }
  throw new Error("Timed out waiting for " + description);
}
test("Board Graph shows ticket hierarchy and Knowledge Graph has its own screen", { timeout: 60_000 }, async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "sdd-ticket-graph-"));
  const env = {
    ...process.env,
    SDD_WORKSPACE: dir,
    SDD_DB: join(dir, "workspace.sqlite"),
    SDD_MASTER_KEY_FILE: join(dir, "master.key"),
  };
  const run = (...args) =>
    execFileSync(process.execPath, [cli, ...args, "--json"], { cwd: dir, env, encoding: "utf8" });
  let server, chrome, ws;
  t.after(async () => {
    ws?.close();
    for (const child of [chrome, server]) {
      if (!child?.pid || child.exitCode !== null || child.signalCode !== null) continue;
      const exited = once(child, "exit");
      child.kill();
      await exited;
    }
    await rm(dir, { recursive: true, force: true });
  });

  const ticket = JSON.parse(run("ticket", "create", "--title", "Graph smoke parent", "--type", "group"));
  const child = JSON.parse(
    run(
      "ticket",
      "create",
      "--title",
      "Graph smoke child with a long title that wraps across two lines in the ticket graph",
      "--type",
      "feature",
      "--parent-id",
      String(ticket.id),
    ),
  );

  server = spawn(process.execPath, [cli, "serve", "--host", "127.0.0.1", "--port", "0"], {
    cwd: dir,
    env,
    stdio: ["ignore", "pipe", "pipe"],
  });
  const url = await new Promise((resolve, reject) => {
    let output = "";
    server.stdout.on("data", (chunk) => {
      output += chunk;
      const match = output.match(/SDD Space running at (http:\/\/127\.0\.0\.1:\d+)/);
      if (match) resolve(match[1]);
    });
    server.stderr.on("data", (chunk) => {
      output += chunk;
    });
    server.once("exit", () => reject(new Error(output)));
  });
  chrome = spawn(
    chromeBinary,
    [
      "--headless",
      "--remote-debugging-port=0",
      "--user-data-dir=" + join(dir, "chrome"),
      "--use-angle=swiftshader",
      "--enable-unsafe-swiftshader",
      "--no-first-run",
      "about:blank",
    ],
    { stdio: ["ignore", "ignore", "pipe"] },
  );
  const debuggerPort = await Promise.race([
    once(chrome, "exit").then(([code]) => {
      throw new Error(`Chromium exited with code ${code} before starting`);
    }),
    until(async () => {
      const text = await readFile(join(dir, "chrome/DevToolsActivePort"), "utf8").catch(() => "");
      return text.split("\n")[0];
    }, "Chromium debugger"),
  ]);
  const pages = await fetch("http://127.0.0.1:" + debuggerPort + "/json/list").then((r) => r.json());
  const page = pages.find((page) => page.type === "page");
  ws = new WebSocket(page.webSocketDebuggerUrl);
  await once(ws, "open");
  const pending = new Map();
  const browserErrors = [];
  let requestId = 0;
  ws.addEventListener("message", ({ data }) => {
    const message = JSON.parse(data);
    if (message.method === "Runtime.exceptionThrown") {
      browserErrors.push(
        message.params.exceptionDetails.exception?.description ?? message.params.exceptionDetails.text,
      );
    }
    const item = pending.get(message.id);
    if (!item) return;
    pending.delete(message.id);
    if (message.error) item.reject(new Error(message.error.message));
    else item.resolve(message.result);
  });
  const cdp = (method, params = {}) =>
    new Promise((resolve, reject) => {
      const id = ++requestId;
      pending.set(id, { resolve, reject });
      ws.send(JSON.stringify({ id, method, params }));
    });
  const evaluate = async (expression) => {
    const result = await cdp("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
    if (result.exceptionDetails)
      throw new Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text);
    return result.result.value;
  };
  const clickButton = (name, section = "body") =>
    until(
      () =>
        evaluate(`(() => {
    const btn = [...document.querySelectorAll(${JSON.stringify(section + " button")})].find((b) => b.textContent.trim() === ${JSON.stringify(name)});
    if (btn) btn.click();
    return Boolean(btn);
  })()`),
      name,
    );
  const input = (selector, value) =>
    evaluate(`(() => {
    const el = document.querySelector(${JSON.stringify(selector)});
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(el, ${JSON.stringify(value)});
    el.dispatchEvent(new Event("input", { bubbles: true }));
  })()`);
  await cdp("Page.enable");
  await cdp("Runtime.enable");
  await cdp("Emulation.setDeviceMetricsOverride", { width: 1440, height: 1160, deviceScaleFactor: 1, mobile: false });
  await cdp("Page.navigate", { url });
  const sidebar = '[aria-label="Workspace navigation"]';
  await until(() => evaluate('Boolean(document.querySelector("[role=tab][data-state=active]"))'), "Board tabs");
  const boardLocation = await evaluate("location.href");
  const boardHistoryLength = await evaluate("history.length");
  const chooseBoardView = (label) =>
    evaluate(
      `document.querySelector('[role="tab"][aria-label="${label}"]').dispatchEvent(new MouseEvent("mousedown", {bubbles:true,button:0}))`,
    );
  await chooseBoardView("Graph");
  await until(
    () =>
      evaluate(
        `Boolean(document.querySelector('[aria-label="Knowledge explorer"]')) || [...document.querySelectorAll('h2')].some(el => el.textContent==="Hierarchy graph")`,
      ),
    "Graph renders",
  );
  assert.equal(
    await evaluate(`[...document.querySelectorAll('h2')].some(el=>el.textContent==="Hierarchy graph")`),
    true,
    "Board Graph must render the original ticket hierarchy",
  );
  assert.equal(await evaluate("location.href"), boardLocation);
  assert.equal(await evaluate("history.length"), boardHistoryLength);
  assert.equal(await evaluate(`Boolean(document.querySelector('[aria-label="Knowledge explorer"]'))`), false);
  await until(
    () =>
      evaluate(
        `[...document.querySelectorAll('foreignObject button')].some(el => el.textContent.includes("Graph smoke child"))`,
      ),
    "ticket nodes",
  );
  const clippedCards = () =>
    evaluate(`(() => {
    const viewport = document.querySelector("foreignObject").ownerSVGElement.getBoundingClientRect();
    return [...document.querySelectorAll("foreignObject")].flatMap(element => {
      const button = element.querySelector("button") ?? element.firstElementChild;
      const card = button.getBoundingClientRect();
      const outer = element.getBoundingClientRect();
      const clipped = card.top < Math.max(outer.top, viewport.top) - 1 ||
        card.bottom > Math.min(outer.bottom, viewport.bottom) + 1 ||
        card.left < Math.max(outer.left, viewport.left) - 1 ||
        card.right > Math.min(outer.right, viewport.right) + 1 ||
        button.scrollHeight > button.clientHeight + 1;
      return clipped ? [button.innerText] : [];
    });
  })()`);
  await wait(250);
  assert.deepEqual(await clippedCards(), [], "all ticket cards and their content must fit the initial graph viewport");
  const camera = () =>
    evaluate(`(() => {
    const svg = document.querySelector("foreignObject").ownerSVGElement;
    const matrix = svg.querySelector("g[transform]").getCTM();
    return { zoom: matrix.a, x: (svg.viewBox.baseVal.width / 2 - matrix.e) / matrix.a, y: (svg.viewBox.baseVal.height / 2 - matrix.f) / matrix.a };
  })()`);
  const beforeZoom = await camera();
  await evaluate(`document.querySelector('button[aria-label="Zoom in"]').click()`);
  await until(async () => (await camera()).zoom > beforeZoom.zoom, "zoom in");
  const afterZoom = await camera();
  assert.ok(
    Math.abs(afterZoom.x - beforeZoom.x) < 0.01 && Math.abs(afterZoom.y - beforeZoom.y) < 0.01,
    "button zoom keeps the viewport center fixed",
  );
  await clickButton("Fit");
  await until(async () => Math.abs((await camera()).zoom - beforeZoom.zoom) < 0.001, "fit restores initial zoom");
  assert.deepEqual(await clippedCards(), [], "fit restores complete cards");
  const start = await evaluate(`(() => {
    const svg = document.querySelector("foreignObject").ownerSVGElement;
    svg.scrollIntoView({block: "center"});
    const rect = svg.getBoundingClientRect();
    return {x: rect.left + 30, y: rect.top + 30};
  })()`);
  await cdp("Input.dispatchMouseEvent", { type: "mousePressed", ...start, button: "left", buttons: 1, clickCount: 1 });
  const end = { x: start.x + 80, y: start.y + 50 };
  await cdp("Input.dispatchMouseEvent", { type: "mouseMoved", ...end, button: "left", buttons: 1 });
  await cdp("Input.dispatchMouseEvent", { type: "mouseReleased", ...end, button: "left", buttons: 0, clickCount: 1 });
  await until(async () => (await camera()).x < beforeZoom.x, "drag pans the graph");
  await clickButton("Fit");
  await until(async () => Math.abs((await camera()).x - beforeZoom.x) < 0.01, "fit restores the graph center");

  await cdp("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 1, mobile: false });
  await wait(250);
  assert.deepEqual(await clippedCards(), [], "all ticket cards must fit a narrow viewport");
  await cdp("Emulation.setDeviceMetricsOverride", { width: 1440, height: 1160, deviceScaleFactor: 1, mobile: false });
  await wait(250);
  await input('input[aria-label="Search tickets"]', "Graph smoke child");
  await until(
    () =>
      evaluate(
        `!Array.from(document.querySelectorAll('foreignObject button')).some(el => el.textContent.includes("Graph smoke parent"))`,
      ),
    "ticket filter",
  );
  const point = await evaluate(`(() => {
    const card = [...document.querySelectorAll("foreignObject button")].find(el => el.textContent.includes("Graph smoke child"));
    card.scrollIntoView({block: "center"});
    const rect = card.getBoundingClientRect();
    return {x: rect.x + rect.width / 2, y: rect.y + rect.height / 2};
  })()`);
  await cdp("Input.dispatchMouseEvent", { type: "mousePressed", ...point, button: "left", buttons: 1, clickCount: 1 });
  await cdp("Input.dispatchMouseEvent", { type: "mouseReleased", ...point, button: "left", buttons: 0, clickCount: 1 });
  await until(() => evaluate(`location.pathname === "/tickets/${child.id}"`), "ticket details navigation");
  await clickButton("Knowledge Graph", sidebar);
  await until(
    () =>
      evaluate(
        `location.pathname === "/sdd/knowledge" && Boolean(document.querySelector('[aria-label="Knowledge explorer"]'))`,
      ),
    "separate Knowledge Graph screen",
  );
  assert.equal(await evaluate(`Boolean(document.querySelector('[aria-label="Board views"]'))`), false);
  await until(
    () => evaluate('document.body.innerText.includes("Project overview · 2 nodes · 1 relationships")'),
    "Board tickets appear in 3D explorer",
  );
  // List view has been removed; verify only 3D view + Jump to node exist.
  assert.equal(
    await evaluate(`[...document.querySelectorAll('button')].some(b => b.textContent.trim() === "List")`),
    false,
    "Knowledge Graph List view button should be removed",
  );
  // Search narrows to 1 Board ticket and auto-focuses it in the inspector.
  await input("#sdd-knowledge-query", "SDD-" + child.id);
  await clickButton("Search");
  await until(
    () => evaluate('document.body.innerText.includes("Filtered graph · 1 nodes · 0 relationships")'),
    "search matches a Board ticket ID",
  );
  const ticketLink = `[aria-label="Selected knowledge and relationships"] a[href="/tickets/${child.id}"]`;
  await until(() => evaluate(`Boolean(document.querySelector('${ticketLink}'))`), "auto-focused ticket link");
  // Lite 3D toggle works in the 3D toolbar.
  await clickButton("Lite 3D");
  await clickButton("Isolate branch", '[aria-label="Selected knowledge and relationships"]');
  await until(
    () => evaluate('document.body.innerText.includes("Isolated branch · 2 nodes · 1 relationships")'),
    "ticket branch follows persisted parent",
  );

  // Cinematic playback replays the isolated branch inside the 3D viewport.
  await clickButton("Play lifecycle");
  await until(
    () => evaluate("Boolean(document.querySelector('[aria-label=\"Cinematic playback\"]'))"),
    "cinematic playback HUD renders",
  );
  await until(
    () => evaluate('document.querySelector(\'[aria-label="Cinematic playback"]\')?.innerText.includes("Step 1 / 2")'),
    "playback starts at Step 1 / 2",
  );
  await clickButton("Next", '[aria-label="Cinematic playback"]');
  await until(
    () => evaluate('document.querySelector(\'[aria-label="Cinematic playback"]\')?.innerText.includes("Step 2 / 2")'),
    "playback advances to Step 2 / 2",
  );
  await clickButton("Prev", '[aria-label="Cinematic playback"]');
  await until(
    () => evaluate('document.querySelector(\'[aria-label="Cinematic playback"]\')?.innerText.includes("Step 1 / 2")'),
    "playback steps back to Step 1 / 2",
  );
  // Closing Branch history drawer must keep playback HUD active and functional.
  await clickButton("Close", '[aria-label="Branch lifetime history"]');
  await until(
    () => evaluate("!document.querySelector('[aria-label=\"Branch lifetime history\"]')"),
    "branch history closes during playback",
  );
  assert.equal(
    await evaluate("Boolean(document.querySelector('[aria-label=\"Cinematic playback\"]'))"),
    true,
    "playback HUD must remain visible when closing branch history",
  );
  await clickButton("Exit playback", '[aria-label="Cinematic playback"]');
  await until(
    () => evaluate("!document.querySelector('[aria-label=\"Cinematic playback\"]')"),
    "cinematic playback exits",
  );
  await clickButton("Branch history");

  // Branch lifetime history drawer for isolated branch.
  await until(
    () => evaluate("Boolean(document.querySelector('[aria-label=\"Branch lifetime history\"]'))"),
    "branch lifetime history panel renders",
  );
  await until(
    () =>
      evaluate(
        'document.querySelector(\'[aria-label="Branch lifetime history"]\').innerText.includes("Graph smoke parent")',
      ),
    "branch lifetime history loads parent ticket events",
  );
  await clickButton("Decisions", '[aria-label="Branch lifetime history"]');
  await clickButton("All", '[aria-label="Branch lifetime history"]');
  await clickButton("Next", '[aria-label="Branch lifetime history"]');

  // Panel-level expand/collapse and entry-level expand all/collapse all.
  await clickButton("Expand history", '[aria-label="Branch lifetime history"]');
  await until(
    () => evaluate('document.querySelector(\'[aria-label="Branch lifetime history"]\')?.dataset.expanded === "true"'),
    "branch history panel expands",
  );
  await clickButton("Compact history", '[aria-label="Branch lifetime history"]');
  await until(
    () => evaluate('document.querySelector(\'[aria-label="Branch lifetime history"]\')?.dataset.expanded === "false"'),
    "branch history panel collapses",
  );
  await clickButton("Expand all", '[aria-label="Branch lifetime history"]');
  await until(
    () =>
      evaluate(
        'document.querySelectorAll(\'[aria-label="Branch lifetime history"] [aria-label="Event details"]\').length > 0',
      ),
    "event details expand",
  );
  await clickButton("Collapse all", '[aria-label="Branch lifetime history"]');
  await until(
    () =>
      evaluate(
        'document.querySelectorAll(\'[aria-label="Branch lifetime history"] [aria-label="Event details"]\').length === 0',
      ),
    "event details collapse",
  );

  // Full screen toggle on Knowledge Graph explorer.
  await clickButton("Full screen");
  await until(
    () => evaluate("Boolean(document.querySelector('[data-fullscreen=\"true\"]'))"),
    "knowledge graph enters full screen",
  );
  await clickButton("Exit full screen");
  await until(
    () => evaluate("Boolean(document.querySelector('[data-fullscreen=\"false\"]'))"),
    "knowledge graph exits full screen",
  );

  await cdp("Page.reload", { ignoreCache: true });
  await until(
    () =>
      evaluate(
        `location.pathname === "/sdd/knowledge" && Boolean(document.querySelector('[aria-label="Knowledge explorer"]'))`,
      ),
    "Knowledge Graph deep link",
  );
  await clickButton("Board", sidebar);
  await until(
    () => evaluate(`location.pathname === "/" && Boolean(document.querySelector('[aria-label="Board views"]'))`),
    "return to ticket board",
  );
  await clickButton("Workflow Runs", sidebar);
  await until(
    () => evaluate('document.body.innerText.includes("No Work Items or workflow runs in this project.")'),
    "runtime empty state",
  );
  assert.equal(await evaluate("location.pathname"), "/sdd/runs");
  assert.deepEqual(await evaluate(`[...document.querySelectorAll('main [role="alert"]')].map(el=>el.innerText)`), []);
  assert.deepEqual(browserErrors, []);
});
