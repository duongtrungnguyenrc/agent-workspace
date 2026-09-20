import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import test from "node:test";
import { createTunnelService } from "./service.ts";

/** A stand-in for a provider process, so the lifecycle is exercised without reaching the network. */
function fakeProcess() {
  const child: any = new EventEmitter();
  child.stdout = new EventEmitter();
  child.stderr = new EventEmitter();
  child.killed = false;
  child.kill = () => {
    child.killed = true;
    return true;
  };
  return child;
}

function setup(options: { installed?: string[] } = {}) {
  const installed = new Set(options.installed ?? ["cloudflared"]);
  const spawned: { file: string; args: string[] }[] = [];
  const children: any[] = [];
  const changes: any[] = [];
  const service = createTunnelService({
    locate: (file) => (installed.has(file) ? `/usr/local/bin/${file}` : null),
    onChange: (state) => changes.push(state),
    startTimeoutMs: 50,
    spawnProcess: ((file: string, args: string[]) => {
      spawned.push({ file, args });
      const child = fakeProcess();
      children.push(child);
      return child;
    }) as any,
  });
  return { service, spawned, children, changes };
}

test("only the providers that are installed are offered, and one can always be pasted in", () => {
  const { service } = setup({ installed: ["cloudflared", "ngrok"] });
  const providers = service.providers();
  assert.deepEqual(
    providers.filter((item) => item.installed).map((item) => item.id),
    ["cloudflared", "ngrok"],
  );
  const tailscale = providers.find((item) => item.id === "tailscale");
  assert.equal(tailscale?.installed, false);
  assert.match(tailscale?.install || "", /tailscale up/);
  // Pasting a URL from something else entirely never depends on a binary being present.
  assert.ok(service.status().available.includes("manual"));
});

test("starting points the provider at the loopback port the server already listens on", async () => {
  const { service, spawned, children } = setup();
  const starting = service.start("cloudflared", 8765);
  // The URL arrives on the provider's output, which is the only way it is ever known.
  children[0].stderr.emit(
    "data",
    "2026-09-20T01:00:00Z INF +----------------------------------------+\n" +
      "2026-09-20T01:00:00Z INF |  https://brave-lion-jumps.trycloudflare.com  |\n",
  );
  const state = await starting;

  assert.deepEqual(spawned[0], {
    file: "/usr/local/bin/cloudflared",
    // No inbound rule and no router: the provider dials out and forwards back to loopback.
    args: ["tunnel", "--url", "http://127.0.0.1:8765", "--no-autoupdate"],
  });
  assert.equal(state.status, "live");
  assert.equal(state.url, "https://brave-lion-jumps.trycloudflare.com");
  assert.equal(state.provider, "cloudflared");
  assert.ok(state.startedAt);
});

test("ngrok's own log format is understood too", async () => {
  const { service, children } = setup({ installed: ["ngrok"] });
  const starting = service.start("ngrok", 8765);
  children[0].stdout.emit(
    "data",
    't=2026-09-20T01:00:00+0700 lvl=info msg="started tunnel" obj=tunnels name=command_line addr=http://localhost:8765 url=https://1a2b3c4d.ngrok-free.app\n',
  );
  const state = await starting;
  assert.equal(state.url, "https://1a2b3c4d.ngrok-free.app");
});

test("a provider that is not installed says so instead of failing obscurely", async () => {
  const { service, spawned } = setup({ installed: [] });
  await assert.rejects(
    () => service.start("cloudflared", 8765),
    /Cloudflare Quick Tunnel is not installed: brew install cloudflared/,
  );
  assert.equal(
    spawned.length,
    0,
    "nothing is launched when the command is missing",
  );
});

test("a provider that never publishes an address is given up on rather than hanging", async () => {
  const { service, children } = setup();
  const state = await service.start("cloudflared", 8765);
  assert.equal(state.status, "failed");
  assert.match(
    state.error || "",
    /did not publish an address within 0s|did not publish an address/,
  );
  assert.equal(
    children[0].killed,
    true,
    "the process must not be left running",
  );
});

test("a provider that exits early reports why", async () => {
  const { service, children } = setup();
  const starting = service.start("cloudflared", 8765);
  children[0].emit("exit", 1);
  const state = await starting;
  assert.equal(state.status, "failed");
  assert.match(
    state.error || "",
    /stopped before it published an address \(exit 1\)/,
  );
});

test("a tunnel that dies after it was live stops being an address anyone can use", async () => {
  const { service, children, changes } = setup();
  const starting = service.start("cloudflared", 8765);
  children[0].stderr.emit(
    "data",
    "https://calm-river-flows.trycloudflare.com\n",
  );
  await starting;
  assert.equal(service.status().status, "live");

  children[0].emit("exit", 0);
  assert.equal(service.status().status, "failed");
  assert.equal(service.status().url, null);
  assert.ok(
    changes.some((state) => state.error === "Cloudflare Quick Tunnel stopped"),
  );
});

test("stopping takes the address down and the process with it", async () => {
  const { service, children } = setup();
  const starting = service.start("cloudflared", 8765);
  children[0].stderr.emit(
    "data",
    "https://quiet-field-grows.trycloudflare.com\n",
  );
  await starting;

  const state = service.stop();
  assert.equal(state.status, "off");
  assert.equal(state.url, null);
  assert.equal(children[0].killed, true);
});

test("starting again replaces the first tunnel rather than leaving two running", async () => {
  const { service, children } = setup();
  const first = service.start("cloudflared", 8765);
  children[0].stderr.emit("data", "https://one.trycloudflare.com\n");
  await first;

  const second = service.start("cloudflared", 8765);
  children[1].stderr.emit("data", "https://two.trycloudflare.com\n");
  const state = await second;
  assert.equal(children[0].killed, true, "the first process must be killed");
  assert.equal(state.url, "https://two.trycloudflare.com");
});

test("an address pasted in by hand must be one that protects what travels over it", () => {
  const { service } = setup();
  assert.throws(() => service.setManual("not a url"), /not a valid URL/);
  assert.throws(
    () => service.setManual("http://example.com"),
    /must use https/,
  );
  // Sessions and invite tokens travel over this, which is the whole reason for the rule.
  const state = service.setManual("https://work.example.com/");
  assert.equal(state.status, "live");
  assert.equal(state.provider, "manual");
  assert.equal(
    state.url,
    "https://work.example.com",
    "a trailing slash would double up later",
  );
});
