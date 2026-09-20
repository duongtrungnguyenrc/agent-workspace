import { spawn, type ChildProcess } from "node:child_process";
import { logger } from "../logging.ts";

/**
 * A public address for this workspace, without touching a router.
 *
 * A tunnel provider runs on this machine, dials out to its own network, and forwards that public hostname back to
 * the loopback port the server already listens on. Nothing is port-forwarded and no inbound firewall rule is needed,
 * because every connection is one this machine opened itself.
 *
 * The providers are interchangeable on purpose: each one is a command that prints a URL, and the workspace is not
 * tied to any of them. A URL from something else entirely can be pasted in instead.
 */

export type TunnelProviderId = "cloudflared" | "ngrok" | "tailscale" | "manual";

export type TunnelState = {
  provider: TunnelProviderId | null;
  status: "off" | "starting" | "live" | "failed";
  url: string | null;
  error: string | null;
  startedAt: string | null;
  /** Which providers are actually installed, so the interface offers what will work. */
  available: TunnelProviderId[];
};

type ProviderDefinition = {
  id: TunnelProviderId;
  label: string;
  command: (port: number) => { file: string; args: string[] };
  /** Pulls the public URL out of whatever the provider writes to its output. */
  match: RegExp;
  /** What to tell someone who does not have it. */
  install: string;
  /** True when the provider needs an account configured before it will run. */
  account: boolean;
};

export const PROVIDERS: ProviderDefinition[] = [
  {
    id: "cloudflared",
    label: "Cloudflare Quick Tunnel",
    command: (port) => ({
      file: "cloudflared",
      args: ["tunnel", "--url", `http://127.0.0.1:${port}`, "--no-autoupdate"],
    }),
    match: /https:\/\/[a-z0-9-]+\.trycloudflare\.com/i,
    install: "brew install cloudflared, or download it from Cloudflare",
    account: false,
  },
  {
    id: "ngrok",
    label: "ngrok",
    command: (port) => ({
      file: "ngrok",
      args: ["http", String(port), "--log", "stdout", "--log-format", "logfmt"],
    }),
    match: /url=(https:\/\/[^\s"]+\.ngrok[^\s"]*)/i,
    install:
      "brew install ngrok, then sign in with `ngrok config add-authtoken`",
    account: true,
  },
  {
    id: "tailscale",
    label: "Tailscale Funnel",
    command: (port) => ({
      file: "tailscale",
      args: ["funnel", "--bg=false", String(port)],
    }),
    match: /https:\/\/[a-z0-9-]+\.[a-z0-9-]+\.ts\.net[^\s]*/i,
    install: "install Tailscale and run `tailscale up` first",
    account: true,
  },
];

/** The URL a person can actually open, normalised so a trailing slash never doubles up later. */
function cleanUrl(value: string) {
  return value
    .trim()
    .replace(/[),.]+$/, "")
    .replace(/\/$/, "");
}

export function createTunnelService(options: {
  /** Where a provider's command actually is: the workspace's own copy first, then the PATH. */
  locate: (file: string) => string | null;
  onChange?: (state: TunnelState) => void;
  spawnProcess?: typeof spawn;
  startTimeoutMs?: number;
}) {
  const spawnCommand = options.spawnProcess || spawn;
  const startTimeout = options.startTimeoutMs ?? 30_000;
  let child: ChildProcess | null = null;
  let listeningPort = 0;
  let state: TunnelState = {
    provider: null,
    status: "off",
    url: null,
    error: null,
    startedAt: null,
    available: [],
  };

  const refreshAvailable = () => {
    state.available = [
      ...PROVIDERS.filter((provider) =>
        options.locate(provider.command(0).file),
      ).map((provider) => provider.id),
      // A URL from anything else can always be pasted in, so this one is always on offer.
      "manual" as const,
    ];
  };
  refreshAvailable();

  const publish = () => {
    options.onChange?.({ ...state });
    return { ...state };
  };

  const settle = (next: Partial<TunnelState>) => {
    state = { ...state, ...next };
    return publish();
  };

  return {
    /** The port this server actually bound, so nothing has to be told it twice. */
    listeningOn(port: number) {
      listeningPort = Number(port) || 0;
    },
    status() {
      refreshAvailable();
      return { ...state };
    },

    /** The provider definitions, with whether each one is installed and what to do if it is not. */
    providers() {
      refreshAvailable();
      return PROVIDERS.map((provider) => ({
        id: provider.id,
        label: provider.label,
        installed: state.available.includes(provider.id),
        install: provider.install,
        account: provider.account,
      }));
    },

    /** A URL someone is hosting themselves — a reverse proxy, a VPN, a tunnel this does not know about. */
    setManual(url: string) {
      const value = cleanUrl(String(url || ""));
      let parsed: URL;
      try {
        parsed = new URL(value);
      } catch {
        throw new Error("that is not a valid URL");
      }
      if (parsed.protocol !== "https:" && !parsed.hostname.endsWith(".local")) {
        // Sessions and invite tokens travel over this. Plain http across the internet would hand them to anyone.
        throw new Error("a shared address must use https");
      }
      this.stop();
      return settle({
        provider: "manual",
        status: "live",
        url: value,
        error: null,
        startedAt: new Date().toISOString(),
      });
    },

    async start(providerId: TunnelProviderId, port?: number) {
      const target = Number(port) || listeningPort;
      if (!target) throw new Error("the server is not listening yet");
      if (providerId === "manual")
        throw new Error("a manual address is set, not started");
      const provider = PROVIDERS.find((item) => item.id === providerId);
      if (!provider) throw new Error(`unknown tunnel provider: ${providerId}`);
      refreshAvailable();
      if (!state.available.includes(provider.id))
        throw new Error(
          `${provider.label} is not installed: ${provider.install}`,
        );

      this.stop();
      settle({
        provider: provider.id,
        status: "starting",
        url: null,
        error: null,
        startedAt: new Date().toISOString(),
      });

      const { file, args } = provider.command(target);
      // The workspace's own copy wins, so installing one takes effect without touching the PATH or restarting.
      const executable = options.locate(file) || file;
      const process_ = spawnCommand(executable, args, {
        stdio: ["ignore", "pipe", "pipe"],
      });
      child = process_;

      return await new Promise<TunnelState>((resolve) => {
        let settled = false;
        const finish = (next: Partial<TunnelState>) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          resolve(settle(next));
        };
        const read = (chunk: Buffer | string) => {
          const text = String(chunk);
          // Providers write their URL to stdout or stderr depending on version and log format.
          const found = text.match(provider.match);
          if (found)
            finish({
              status: "live",
              url: cleanUrl(found[1] || found[0]),
              error: null,
            });
        };
        process_.stdout?.on("data", read);
        process_.stderr?.on("data", read);
        process_.on("error", (error: Error) =>
          finish({ status: "failed", url: null, error: error.message }),
        );
        process_.on("exit", (code: number | null) => {
          if (child === process_) child = null;
          if (!settled)
            return finish({
              status: "failed",
              url: null,
              error: `${provider.label} stopped before it published an address (exit ${code})`,
            });
          // A tunnel that dies later is no longer an address anyone can use.
          settle({
            status: "failed",
            url: null,
            error: `${provider.label} stopped`,
          });
          logger.warn("tunnel stopped", { provider: provider.id, code });
        });
        const timer = setTimeout(() => {
          process_.kill();
          finish({
            status: "failed",
            url: null,
            error: `${provider.label} did not publish an address within ${Math.round(startTimeout / 1000)}s`,
          });
        }, startTimeout);
      });
    },

    stop() {
      if (child) {
        child.removeAllListeners("exit");
        child.kill();
        child = null;
      }
      return settle({
        provider: null,
        status: "off",
        url: null,
        error: null,
        startedAt: null,
      });
    },
  };
}
