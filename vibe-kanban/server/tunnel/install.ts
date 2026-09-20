import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { logger } from "../logging.ts";

/**
 * Getting a tunnel provider onto this machine without sending anyone to a terminal.
 *
 * The binary goes into the workspace's own `.vibe-kanban/bin`, not into the system: nothing needs sudo, nothing
 * outside the workspace changes, and removing it is deleting a file. Every URL below is fixed in this table — the
 * only thing that varies is which platform this is, read from the process and never from a request — so there is no
 * way to point this at something else.
 */

const MAX_DOWNLOAD_BYTES = 200 * 1024 * 1024;

type Recipe = {
  /** Where the official build lives. https only, and no part of it comes from the caller. */
  url: string;
  /** How it arrives: on its own, or inside an archive that has to be opened. */
  archive?: "tgz" | "zip";
  /** What the binary is called once it is unpacked. */
  binary: string;
};

type ProviderInstall = {
  id: string;
  label: string;
  /** Null when this provider cannot be installed as a single file, and needs its own installer. */
  recipe: (platform: string, arch: string) => Recipe | null;
  /** How to ask it what version it is, which is how an install is proved rather than assumed. */
  verify: string[];
  manual: string;
};

const CLOUDFLARED: ProviderInstall = {
  id: "cloudflared",
  label: "Cloudflare Quick Tunnel",
  recipe: (platform, arch) => {
    const cpu = arch === "arm64" ? "arm64" : "amd64";
    if (platform === "darwin")
      return {
        url: `https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-darwin-${cpu}.tgz`,
        archive: "tgz",
        binary: "cloudflared",
      };
    if (platform === "linux")
      return {
        url: `https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-linux-${cpu}`,
        binary: "cloudflared",
      };
    if (platform === "win32")
      return {
        url: `https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-windows-${cpu}.exe`,
        binary: "cloudflared.exe",
      };
    return null;
  },
  verify: ["--version"],
  manual:
    "https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/downloads/",
};

const NGROK: ProviderInstall = {
  id: "ngrok",
  label: "ngrok",
  recipe: (platform, arch) => {
    const cpu = arch === "arm64" ? "arm64" : "amd64";
    if (platform === "darwin")
      return {
        url: `https://bin.equinox.io/c/bNyj1mQVY4c/ngrok-v3-stable-darwin-${cpu}.zip`,
        archive: "zip",
        binary: "ngrok",
      };
    if (platform === "linux")
      return {
        url: `https://bin.equinox.io/c/bNyj1mQVY4c/ngrok-v3-stable-linux-${cpu}.tgz`,
        archive: "tgz",
        binary: "ngrok",
      };
    if (platform === "win32")
      return {
        url: "https://bin.equinox.io/c/bNyj1mQVY4c/ngrok-v3-stable-windows-amd64.zip",
        archive: "zip",
        binary: "ngrok.exe",
      };
    return null;
  },
  verify: ["version"],
  manual: "https://ngrok.com/download",
};

const TAILSCALE: ProviderInstall = {
  id: "tailscale",
  label: "Tailscale Funnel",
  // Tailscale is a daemon that has to be part of the system, not a binary a workspace can keep to itself.
  recipe: () => null,
  verify: ["version"],
  manual: "https://tailscale.com/download",
};

export const INSTALLERS = [CLOUDFLARED, NGROK, TAILSCALE];

export type InstallProgress = {
  provider: string;
  stage: "downloading" | "unpacking" | "verifying" | "installed" | "failed";
  message: string;
  percent?: number;
};

export function createProviderInstaller(options: {
  binDir: string;
  platform?: string;
  arch?: string;
  onProgress?: (progress: InstallProgress) => void;
  fetchImpl?: typeof fetch;
  runCommand?: typeof spawnSync;
  /** How long a download may go without producing bytes before it is given up on. */
  stallMs?: number;
}) {
  const platform = options.platform || process.platform;
  const arch = options.arch || process.arch;
  const fetchImpl = options.fetchImpl || fetch;
  const run = options.runCommand || spawnSync;
  const stallMs = options.stallMs ?? 60_000;
  const report = (progress: InstallProgress) => {
    options.onProgress?.(progress);
    return progress;
  };

  const installedPath = (binary: string) => {
    const candidate = join(options.binDir, binary);
    return existsSync(candidate) ? candidate : null;
  };

  return {
    /** Publishing a failure that happened around an install rather than inside it. */
    report,
    /** What each provider can be given, and whether this workspace already has it. */
    catalogue() {
      return INSTALLERS.map((installer) => {
        const recipe = installer.recipe(platform, arch);
        return {
          id: installer.id,
          label: installer.label,
          installable: Boolean(recipe),
          managed: Boolean(recipe && installedPath(recipe.binary)),
          manual: installer.manual,
          // Shown before anything is downloaded, so nobody has to take the source on trust.
          source: recipe?.url || null,
        };
      });
    },

    /** The copy this workspace keeps, if it has one. Checked before the PATH so an install takes effect at once. */
    resolve(binary: string) {
      for (const suffix of ["", ".exe"]) {
        const found = installedPath(`${binary}${suffix}`);
        if (found) return found;
      }
      return null;
    },

    async install(providerId: string) {
      const installer = INSTALLERS.find((item) => item.id === providerId);
      if (!installer) throw new Error(`unknown provider: ${providerId}`);
      const recipe = installer.recipe(platform, arch);
      if (!recipe)
        throw new Error(
          `${installer.label} cannot be installed from here on ${platform}; see ${installer.manual}`,
        );

      mkdirSync(options.binDir, { recursive: true });
      const staging = join(options.binDir, `.staging-${installer.id}`);
      rmSync(staging, { recursive: true, force: true });
      mkdirSync(staging, { recursive: true });

      try {
        report({
          provider: installer.id,
          stage: "downloading",
          message: `Fetching ${recipe.url}`,
          percent: 0,
        });
        // The timeout guards reaching the server, not the transfer: a provider is tens of megabytes and a slow
        // link is not a failure. Once bytes are flowing, it is the gap between them that matters.
        const reaching = new AbortController();
        const reachTimer = setTimeout(() => reaching.abort(), stallMs);
        let response;
        try {
          response = await fetchImpl(recipe.url, {
            redirect: "follow",
            signal: reaching.signal,
          });
        } finally {
          clearTimeout(reachTimer);
        }
        if (!response.ok)
          throw new Error(`download failed with ${response.status}`);
        const body = await readBody(response, {
          stallMs,
          onBytes: (received, total) =>
            report({
              provider: installer.id,
              stage: "downloading",
              message: total
                ? `${megabytes(received)} of ${megabytes(total)}`
                : `${megabytes(received)} so far`,
              percent: total ? Math.round((received / total) * 100) : undefined,
            }),
        });
        if (!body.length) throw new Error("the download was empty");
        if (body.length > MAX_DOWNLOAD_BYTES)
          throw new Error("the download was larger than expected");

        const downloaded = join(
          staging,
          recipe.archive ? `payload.${recipe.archive}` : recipe.binary,
        );
        writeFileSync(downloaded, body);

        if (recipe.archive) {
          report({
            provider: installer.id,
            stage: "unpacking",
            message: "Opening the archive",
          });
          const unpack =
            recipe.archive === "tgz"
              ? run("tar", ["-xzf", downloaded, "-C", staging], {
                  encoding: "utf8",
                })
              : run("unzip", ["-o", "-q", downloaded, "-d", staging], {
                  encoding: "utf8",
                });
          if (unpack.status !== 0)
            throw new Error(
              `could not open the archive: ${String(unpack.stderr || "")
                .trim()
                .slice(0, 200)}`,
            );
        }

        // An archive may put the binary in a subdirectory, so it is looked for rather than assumed.
        const found = findBinary(staging, recipe.binary);
        if (!found) throw new Error(`${recipe.binary} was not in the download`);
        chmodSync(found, 0o755);

        report({
          provider: installer.id,
          stage: "verifying",
          message: "Checking it runs",
        });
        const check = run(found, installer.verify, {
          encoding: "utf8",
          timeout: 30_000,
        });
        if (check.status !== 0)
          throw new Error("the downloaded file did not run on this machine");
        const version = String(check.stdout || check.stderr || "")
          .split("\n")[0]
          .trim()
          .slice(0, 120);

        const destination = join(options.binDir, recipe.binary);
        rmSync(destination, { force: true });
        renameSync(found, destination);
        chmodSync(destination, 0o755);
        return report({
          provider: installer.id,
          stage: "installed",
          message: version || `${installer.label} is ready`,
        });
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        logger.warn("provider install failed", {
          provider: installer.id,
          message,
        });
        return report({
          provider: installer.id,
          stage: "failed",
          message: `${message}. Install it yourself from ${installer.manual}`,
        });
      } finally {
        rmSync(staging, { recursive: true, force: true });
      }
    },

    /** Removing what this workspace put there. Anything installed system-wide is left alone. */
    remove(providerId: string) {
      const installer = INSTALLERS.find((item) => item.id === providerId);
      const recipe = installer?.recipe(platform, arch);
      if (!recipe) return { removed: false };
      const path = installedPath(recipe.binary);
      if (!path) return { removed: false };
      rmSync(path, { force: true });
      return { removed: true };
    },
  };
}

function megabytes(bytes: number) {
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

/**
 * Reads the body as it arrives rather than waiting for all of it, so a provider that is tens of megabytes over a
 * slow link reports what it is doing — and so a download that stops producing bytes is given up on rather than
 * hanging until somebody notices.
 */
async function readBody(
  response: {
    body?: any;
    arrayBuffer: () => Promise<ArrayBuffer>;
    headers?: any;
  },
  options: {
    stallMs: number;
    onBytes: (received: number, total: number) => void;
  },
) {
  const reader = response.body?.getReader?.();
  if (!reader) return Buffer.from(await response.arrayBuffer());
  const total = Number(response.headers?.get?.("content-length") || 0);
  const chunks: Buffer[] = [];
  let received = 0;
  let announced = -1;
  for (;;) {
    const next = await Promise.race([
      reader.read(),
      new Promise<never>((_resolve, reject) =>
        setTimeout(
          () => reject(new Error("the download stopped part way through")),
          options.stallMs,
        ).unref?.(),
      ),
    ]);
    if (next.done) break;
    const chunk = Buffer.from(next.value);
    chunks.push(chunk);
    received += chunk.length;
    // One report per whole percent, or per megabyte when the size is unknown.
    const step = total
      ? Math.round((received / total) * 100)
      : Math.floor(received / (1024 * 1024));
    if (step !== announced) {
      announced = step;
      options.onBytes(received, total);
    }
  }
  return Buffer.concat(chunks);
}

/** Looks a few levels down, because archives differ in how deeply they bury the thing you wanted. */
function findBinary(directory: string, name: string, depth = 0): string | null {
  if (depth > 3) return null;
  let entries: string[];
  try {
    entries = readdirSync(directory);
  } catch {
    return null;
  }
  for (const entry of entries) {
    const candidate = join(directory, entry);
    let stats;
    try {
      stats = statSync(candidate);
    } catch {
      continue;
    }
    if (stats.isFile() && entry === name) return candidate;
    if (stats.isDirectory()) {
      const nested = findBinary(candidate, name, depth + 1);
      if (nested) return nested;
    }
  }
  return null;
}
