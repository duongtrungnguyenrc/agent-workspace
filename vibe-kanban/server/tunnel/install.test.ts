import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { INSTALLERS, createProviderInstaller } from "./install.ts";

const root = mkdtempSync(join(tmpdir(), "vk-install-"));
process.on("exit", () => rmSync(root, { recursive: true, force: true }));

/** A provider build, as it would actually arrive: a real executable, optionally inside a real archive. */
function build(kind: "raw" | "tgz" | "zip", name = "cloudflared") {
  const source = mkdtempSync(join(root, "src-"));
  const binary = join(source, name);
  writeFileSync(binary, '#!/bin/sh\necho "fake 2026.1.1"\n');
  chmodSync(binary, 0o755);
  if (kind === "raw") return readFileSync(binary);
  const archive = join(source, kind === "tgz" ? "payload.tgz" : "payload.zip");
  if (kind === "tgz")
    execFileSync("tar", ["-czf", archive, "-C", source, name]);
  else execFileSync("zip", ["-q", "-j", archive, binary]);
  return readFileSync(archive);
}

function installer(
  options: {
    body?: Buffer;
    status?: number;
    platform?: string;
    arch?: string;
  } = {},
) {
  const binDir = mkdtempSync(join(root, "bin-"));
  const progress: any[] = [];
  const asked: string[] = [];
  const service = createProviderInstaller({
    binDir,
    platform: options.platform || "darwin",
    arch: options.arch || "arm64",
    onProgress: (value) => progress.push(value),
    fetchImpl: (async (url: string) => {
      asked.push(String(url));
      return {
        ok: (options.status ?? 200) < 400,
        status: options.status ?? 200,
        arrayBuffer: async () => options.body ?? Buffer.alloc(0),
      };
    }) as any,
  });
  return { service, binDir, progress, asked };
}

test("every URL is fixed in the table, built only from what this machine is", () => {
  for (const item of INSTALLERS) {
    for (const platform of ["darwin", "linux", "win32"]) {
      for (const arch of ["arm64", "x64"]) {
        const recipe = item.recipe(platform, arch);
        if (!recipe) continue;
        assert.match(
          recipe.url,
          /^https:\/\//,
          `${item.id} must download over https`,
        );
        assert.doesNotMatch(
          recipe.url,
          /\$\{|%s|undefined/,
          "no gaps left in the URL",
        );
      }
    }
  }
  // Tailscale is a system daemon, so it is offered as instructions rather than pretended to be a file.
  assert.equal(TAILSCALE_RECIPE(), null);
  function TAILSCALE_RECIPE() {
    return INSTALLERS.find((item) => item.id === "tailscale")!.recipe(
      "darwin",
      "arm64",
    );
  }
});

test("a provider arrives, is proved to run, and is then the one that gets used", async () => {
  const { service, binDir, progress, asked } = installer({
    body: build("tgz"),
  });
  assert.equal(service.resolve("cloudflared"), null);

  const result = await service.install("cloudflared");
  assert.equal(result.stage, "installed", result.message);
  assert.match(
    result.message,
    /fake 2026\.1\.1/,
    "the version it reported is what proves it ran",
  );
  assert.deepEqual(
    progress.map((item) => item.stage),
    ["downloading", "unpacking", "verifying", "installed"],
  );
  assert.match(asked[0], /^https:\/\/github\.com\/cloudflare\/cloudflared\//);

  // It lives in the workspace, not in the system, and is what the tunnel will run from now on.
  const path = service.resolve("cloudflared");
  assert.equal(path, join(binDir, "cloudflared"));
  assert.equal(
    spawnSync(path!, ["--version"], { encoding: "utf8" }).stdout.trim(),
    "fake 2026.1.1",
  );
  assert.equal(
    service.catalogue().find((item) => item.id === "cloudflared")?.managed,
    true,
  );
});

test("a zip is opened the same way, wherever the binary sits inside it", async () => {
  const { service } = installer({ body: build("zip", "ngrok") });
  const result = await service.install("ngrok");
  assert.equal(result.stage, "installed", result.message);
  assert.ok(service.resolve("ngrok"));
});

test("a plain binary with no archive is handled too", async () => {
  const { service } = installer({ body: build("raw"), platform: "linux" });
  const result = await service.install("cloudflared");
  assert.equal(result.stage, "installed", result.message);
  assert.ok(service.resolve("cloudflared"));
});

test("a download that fails leaves nothing behind and says where to get it", async () => {
  const { service, binDir, progress } = installer({ status: 404 });
  const result = await service.install("cloudflared");
  assert.equal(result.stage, "failed");
  assert.match(result.message, /download failed with 404/);
  assert.match(
    result.message,
    /developers\.cloudflare\.com/,
    "a dead end must point somewhere",
  );
  assert.equal(service.resolve("cloudflared"), null);
  assert.equal(
    existsSync(join(binDir, ".staging-cloudflared")),
    false,
    "no half-install is left",
  );
  assert.equal(progress.at(-1)?.stage, "failed");
});

test("something that downloads but does not run is not kept", async () => {
  const { service, binDir } = installer({
    body: Buffer.from("not a program at all"),
  });
  const result = await service.install("cloudflared");
  assert.equal(result.stage, "failed");
  assert.equal(
    service.resolve("cloudflared"),
    null,
    "a file that cannot run is not an install",
  );
  assert.equal(existsSync(join(binDir, "cloudflared")), false);
});

test("an empty download is refused rather than written", async () => {
  const { service } = installer({ body: Buffer.alloc(0) });
  const result = await service.install("cloudflared");
  assert.equal(result.stage, "failed");
  assert.match(result.message, /empty/);
});

test("only the providers in the table can be asked for", async () => {
  const { service } = installer();
  await assert.rejects(
    () => service.install("../../etc/passwd"),
    /unknown provider/,
  );
  await assert.rejects(() => service.install("curl"), /unknown provider/);
  await assert.rejects(
    () => service.install("tailscale"),
    /cannot be installed from here/,
    "a system daemon is not something a workspace installs behind your back",
  );
});

test("removing takes back only what this workspace put there", async () => {
  const { service, binDir } = installer({ body: build("tgz") });
  await service.install("cloudflared");
  assert.ok(service.resolve("cloudflared"));
  assert.deepEqual(service.remove("cloudflared"), { removed: true });
  assert.equal(service.resolve("cloudflared"), null);
  assert.deepEqual(
    service.remove("cloudflared"),
    { removed: false },
    "removing twice is not an error",
  );
  // Nothing outside the workspace's own folder was ever touched.
  assert.equal(existsSync(binDir), true);
  assert.deepEqual(service.remove("tailscale"), { removed: false });
});

test("the catalogue says what can be installed here before anything is downloaded", () => {
  const { service } = installer();
  const catalogue = service.catalogue();
  const cloudflared = catalogue.find((item) => item.id === "cloudflared")!;
  assert.equal(cloudflared.installable, true);
  assert.equal(cloudflared.managed, false);
  assert.match(
    cloudflared.source!,
    /^https:\/\//,
    "the source is shown before it is fetched",
  );

  const tailscale = catalogue.find((item) => item.id === "tailscale")!;
  assert.equal(tailscale.installable, false);
  assert.equal(tailscale.source, null);
  assert.match(tailscale.manual, /tailscale\.com/);
});

test("nothing is written anywhere until a download has been asked for", () => {
  const binDir = join(root, "untouched");
  createProviderInstaller({
    binDir,
    platform: "darwin",
    arch: "arm64",
  }).catalogue();
  assert.equal(
    existsSync(binDir),
    false,
    "listing what is available must not create anything",
  );
  mkdirSync(binDir, { recursive: true });
});

/** A response whose body arrives in pieces, the way a real one does. */
function streamed(
  chunks: Buffer[],
  options: { total?: number; stallAfter?: number } = {},
) {
  let index = 0;
  return {
    ok: true,
    status: 200,
    headers: {
      get: (name: string) =>
        name === "content-length" && options.total
          ? String(options.total)
          : null,
    },
    body: {
      getReader: () => ({
        read: async () => {
          if (options.stallAfter !== undefined && index === options.stallAfter)
            return await new Promise(() => {}); // never resolves, like a transfer that died
          if (index >= chunks.length) return { done: true, value: undefined };
          return { done: false, value: chunks[index++] };
        },
      }),
    },
    arrayBuffer: async () => Buffer.concat(chunks),
  };
}

test("a long download reports how far along it is rather than going quiet", async () => {
  const payload = build("tgz");
  const pieces = [payload.subarray(0, 10), payload.subarray(10)];
  const progress: any[] = [];
  const service = createProviderInstaller({
    binDir: mkdtempSync(join(root, "bin-")),
    platform: "darwin",
    arch: "arm64",
    onProgress: (value) => progress.push(value),
    fetchImpl: (async () => streamed(pieces, { total: payload.length })) as any,
  });

  const result = await service.install("cloudflared");
  assert.equal(result.stage, "installed", result.message);
  const percents = progress
    .filter((item) => item.stage === "downloading")
    .map((item) => item.percent);
  assert.ok(
    percents.length > 1,
    "silence for minutes is the thing being fixed",
  );
  assert.equal(percents.at(-1), 100, "and it finishes at the end");
  assert.match(
    progress.find((item) => item.percent === 100).message,
    /MB of .*MB/,
    "it says how much of how much",
  );
});

test("a transfer that dies half way is given up on instead of hanging", async () => {
  const payload = build("tgz");
  const service = createProviderInstaller({
    binDir: mkdtempSync(join(root, "bin-")),
    platform: "darwin",
    arch: "arm64",
    stallMs: 60,
    fetchImpl: (async () =>
      streamed([payload.subarray(0, 4), payload.subarray(4)], {
        total: payload.length,
        stallAfter: 1,
      })) as any,
  });

  const started = Date.now();
  const result = await service.install("cloudflared");
  assert.equal(result.stage, "failed");
  assert.match(result.message, /stopped part way through/);
  assert.ok(
    Date.now() - started < 5_000,
    "it must not wait for a transfer that is never coming",
  );
  assert.equal(service.resolve("cloudflared"), null);
});

test("a server that never answers at all is given up on too", async () => {
  const service = createProviderInstaller({
    binDir: mkdtempSync(join(root, "bin-")),
    platform: "darwin",
    arch: "arm64",
    stallMs: 50,
    fetchImpl: ((_url: string, init: any) =>
      new Promise((_resolve, reject) => {
        init.signal.addEventListener("abort", () =>
          reject(new Error("This operation was aborted")),
        );
      })) as any,
  });
  const result = await service.install("cloudflared");
  assert.equal(result.stage, "failed");
  assert.match(result.message, /aborted/i);
});
