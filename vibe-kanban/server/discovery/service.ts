import { createSocket, type Socket } from "node:dgram";
import { networkInterfaces } from "node:os";
import { logger } from "../logging.ts";

/**
 * Finding the other workspaces on this network, and being found by them.
 *
 * Working together over a LAN needs no tunnel and no link passed around: everyone is already on the same wire. What
 * is missing is knowing the address, so each workspace says where it is on a multicast group and listens for the
 * others doing the same.
 *
 * A beacon carries where a workspace is and what it is called — never who is in it, and never anything secret.
 * Joining still needs an invite, so being visible is an introduction rather than a way in.
 */

export const DISCOVERY_GROUP = "239.255.60.60";
export const DISCOVERY_PORT = 48765;
const BEACON_MS = 5_000;
/** Four missed beacons: long enough to ride out a dropped packet, short enough that a closed laptop disappears. */
const PEER_TTL_MS = 21_000;
const MAX_PEERS = 64;
const MAGIC = "vibe-kanban/discovery@1";

export type DiscoveredPeer = {
  id: string;
  name: string;
  /** What this workspace is called on the network, independent of the address it happens to answer on. */
  code: string;
  url: string;
  /** Whether this workspace asks for an invite, which every shared one does. */
  requiresInvite: boolean;
  address: string;
  firstSeen: string;
  lastSeen: string;
};

/** Every address this machine answers on, so a phone on the same wifi has something to open. */
export function lanAddresses() {
  const found: { name: string; address: string }[] = [];
  for (const [name, list] of Object.entries(networkInterfaces())) {
    for (const entry of list || []) {
      if (entry.family !== "IPv4" || entry.internal) continue;
      found.push({ name, address: entry.address });
    }
  }
  return found;
}

export function lanUrl(port: number) {
  const first = lanAddresses()[0];
  return first ? `http://${first.address}:${port}` : null;
}

/** A beacon is a stranger's packet: anything unexpected in it is dropped rather than believed. */
function parseBeacon(raw: Buffer, from: string): DiscoveredPeer | null {
  if (raw.length > 2048) return null;
  let payload: any;
  try {
    payload = JSON.parse(raw.toString("utf8"));
  } catch {
    return null;
  }
  if (!payload || payload.magic !== MAGIC) return null;
  const id = String(payload.id || "").slice(0, 64);
  const url = String(payload.url || "");
  if (!id || !url) return null;
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
  const at = new Date().toISOString();
  return {
    id,
    code: String(payload.code || "")
      .toUpperCase()
      .replace(/[^A-Z0-9]/g, "")
      .slice(0, 16),
    // Shown next to an address, so it must not be able to pretend to be the interface around it.
    name: String(payload.name || "Vibe Kanban")
      .replace(/[\u0000-\u001f<>]/g, "")
      .slice(0, 60),
    url: parsed.origin,
    requiresInvite: payload.requiresInvite !== false,
    address: from,
    firstSeen: at,
    lastSeen: at,
  };
}

export function createDiscoveryService(options: {
  instanceId: string;
  onChange?: (peers: DiscoveredPeer[]) => void;
  /** Swapped out in tests, where two services talk to each other over loopback. */
  createSocket?: typeof createSocket;
  beaconMs?: number;
  ttlMs?: number;
}) {
  const makeSocket = options.createSocket || createSocket;
  const beaconMs = options.beaconMs ?? BEACON_MS;
  const ttlMs = options.ttlMs ?? PEER_TTL_MS;
  const peers = new Map<string, DiscoveredPeer>();
  let socket: Socket | null = null;
  let timer: ReturnType<typeof setInterval> | null = null;
  let advertising: {
    name: string;
    code: string;
    url: string;
    requiresInvite: boolean;
  } | null = null;

  const prune = () => {
    const cutoff = Date.now() - ttlMs;
    let dropped = false;
    for (const [id, peer] of peers) {
      if (Date.parse(peer.lastSeen) < cutoff) {
        peers.delete(id);
        dropped = true;
      }
    }
    return dropped;
  };

  const publish = () => options.onChange?.([...peers.values()]);

  const send = () => {
    if (!socket || !advertising) return;
    const beacon = Buffer.from(
      JSON.stringify({ magic: MAGIC, id: options.instanceId, ...advertising }),
    );
    socket.send(
      beacon,
      0,
      beacon.length,
      DISCOVERY_PORT,
      DISCOVERY_GROUP,
      (error) => {
        if (error)
          logger.warn("discovery beacon failed", { error: error.message });
      },
    );
  };

  const listen = () => {
    if (socket) return socket;
    const next = makeSocket({ type: "udp4", reuseAddr: true });
    next.on("error", (error: Error) => {
      logger.warn("discovery socket failed", { error: error.message });
      next.close();
      if (socket === next) socket = null;
    });
    next.on("message", (raw: Buffer, info: { address: string }) => {
      const peer = parseBeacon(raw, info.address);
      // A workspace does not discover itself, and a flood of strangers does not grow without bound.
      if (!peer || peer.id === options.instanceId) return;
      const existing = peers.get(peer.id);
      if (!existing && peers.size >= MAX_PEERS) return;
      peers.set(
        peer.id,
        existing ? { ...peer, firstSeen: existing.firstSeen } : peer,
      );
      if (!existing) publish();
    });
    next.bind(DISCOVERY_PORT, () => {
      try {
        next.addMembership(DISCOVERY_GROUP);
        next.setMulticastTTL(1); // This network only: a beacon has no business crossing a router.
        next.setMulticastLoopback(true);
      } catch (error) {
        logger.warn("discovery could not join the group", {
          error: error instanceof Error ? error.message : String(error),
        });
      }
    });
    socket = next;
    return next;
  };

  return {
    /** Listening costs nothing and gives away nothing, so it starts on its own. */
    start() {
      listen();
      if (!timer)
        timer = setInterval(() => {
          send();
          if (prune()) publish();
        }, beaconMs);
      return this.status();
    },

    /**
     * Saying where this workspace is. Only worth doing once it is actually reachable from the network, which is
     * what LAN mode means — before that the address in the beacon would be one nothing answers on.
     */
    advertise(
      value: {
        name: string;
        code: string;
        url: string;
        requiresInvite?: boolean;
      } | null,
    ) {
      advertising = value
        ? {
            name: String(value.name || "Vibe Kanban").slice(0, 60),
            code: String(value.code || "").slice(0, 16),
            url: String(value.url),
            requiresInvite: value.requiresInvite !== false,
          }
        : null;
      if (advertising) {
        listen();
        send();
      }
      return this.status();
    },

    /** Where the workspace with this code is answering, right now. The point of a code is that this can change. */
    resolve(code: string) {
      const wanted = String(code || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
      if (!wanted) return null;
      return (
        [...peers.values()].find((peer) => peer.code === wanted)?.url || null
      );
    },

    peers() {
      if (prune()) publish();
      return [...peers.values()].sort((a, b) => a.name.localeCompare(b.name));
    },

    status() {
      return {
        listening: Boolean(socket),
        advertising: advertising ? advertising.url : null,
        peers: this.peers(),
      };
    },

    stop() {
      if (timer) {
        clearInterval(timer);
        timer = null;
      }
      advertising = null;
      if (socket) {
        try {
          socket.close();
        } catch {
          /* Already closed, which is the state we wanted. */
        }
        socket = null;
      }
      peers.clear();
    },
  };
}
