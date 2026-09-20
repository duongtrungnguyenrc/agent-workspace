import assert from "node:assert/strict";
import test from "node:test";
import {
  DISCOVERY_GROUP,
  DISCOVERY_PORT,
  createDiscoveryService,
  lanAddresses,
  lanUrl,
} from "./service.ts";

/**
 * A stand-in multicast group: every socket built here shares one bus, so two services can find each other without
 * touching a real network interface — and without a test that passes or fails depending on the wifi.
 */
function bus() {
  const sockets: any[] = [];
  const create = () => {
    const handlers = new Map<string, Function[]>();
    const socket: any = {
      closed: false,
      sent: [] as any[],
      on(event: string, handler: Function) {
        handlers.set(event, [...(handlers.get(event) || []), handler]);
        return socket;
      },
      emit(event: string, ...args: any[]) {
        for (const handler of handlers.get(event) || []) handler(...args);
      },
      bind(_port: number, ready?: () => void) {
        ready?.();
      },
      addMembership() {},
      setMulticastTTL() {},
      setMulticastLoopback() {},
      send(
        buffer: Buffer,
        _offset: number,
        _length: number,
        port: number,
        group: string,
        done?: Function,
      ) {
        socket.sent.push({ port, group, body: buffer.toString("utf8") });
        for (const peer of sockets) {
          if (peer.closed) continue;
          peer.emit("message", buffer, {
            address: socket.address_ || "192.168.1.9",
          });
        }
        done?.(null);
      },
      close() {
        socket.closed = true;
      },
    };
    sockets.push(socket);
    return socket;
  };
  return { create, sockets };
}

function workspace(id: string, wire: ReturnType<typeof bus>, address?: string) {
  const changes: any[][] = [];
  const service = createDiscoveryService({
    instanceId: id,
    onChange: (peers) => changes.push(peers),
    beaconMs: 10_000,
    createSocket: (() => {
      const socket = wire.create();
      socket.address_ = address;
      return socket;
    }) as any,
  });
  return { service, changes };
}

test("a workspace that says where it is becomes findable by the others", () => {
  const wire = bus();
  const mine = workspace("mine", wire, "192.168.1.10");
  const theirs = workspace("theirs", wire, "192.168.1.42");
  mine.service.start();
  theirs.service.start();

  theirs.service.advertise({
    name: "Nguyên's workspace",
    code: "NGUYEN01",
    url: "http://192.168.1.42:8765",
  });

  const found = mine.service.peers();
  assert.equal(found.length, 1);
  assert.equal(found[0].id, "theirs");
  assert.equal(found[0].name, "Nguyên's workspace");
  assert.equal(found[0].url, "http://192.168.1.42:8765");
  assert.equal(found[0].requiresInvite, true, "being visible is not a way in");
  assert.equal(found[0].address, "192.168.1.42");
  assert.equal(mine.changes.length, 1, "a new workspace is news exactly once");

  mine.service.stop();
  theirs.service.stop();
});

test("a workspace is found by its code, whatever address it is on today", () => {
  const wire = bus();
  const mine = workspace("mine", wire);
  const theirs = workspace("theirs", wire);
  try {
    mine.service.start();
    theirs.service.start();
    theirs.service.advertise({
      name: "Theirs",
      code: "K7M2QP9X",
      url: "http://192.168.1.42:8765",
    });
    assert.equal(mine.service.resolve("K7M2QP9X"), "http://192.168.1.42:8765");
    // Typed the way a person would: lower case, with the spacing they saw on screen.
    assert.equal(mine.service.resolve("k7m2-qp9x"), "http://192.168.1.42:8765");
    assert.equal(mine.service.resolve("NOBODY01"), null);
    assert.equal(mine.service.resolve(""), null);

    // They move to another network and announce again; the same code still finds them.
    theirs.service.advertise({
      name: "Theirs",
      code: "K7M2QP9X",
      url: "http://10.0.0.9:9100",
    });
    assert.equal(mine.service.resolve("K7M2QP9X"), "http://10.0.0.9:9100");
  } finally {
    mine.service.stop();
    theirs.service.stop();
  }
});

test("a beacon goes to the group and nowhere else", () => {
  const wire = bus();
  const mine = workspace("mine", wire);
  mine.service.start();
  mine.service.advertise({ name: "Mine", code: "MINE0001", url: "http://192.168.1.10:8765" });
  const { port, group } = wire.sockets[0].sent[0];
  assert.deepEqual(
    { port, group },
    { port: DISCOVERY_PORT, group: DISCOVERY_GROUP },
  );
  mine.service.stop();
});

test("a workspace never discovers itself", () => {
  const wire = bus();
  const mine = workspace("mine", wire);
  mine.service.start();
  mine.service.advertise({ name: "Mine", code: "MINE0001", url: "http://192.168.1.10:8765" });
  assert.deepEqual(mine.service.peers(), []);
  mine.service.stop();
});

test("listening gives nothing away, so it happens before anything is advertised", () => {
  const wire = bus();
  const mine = workspace("mine", wire);
  const status = mine.service.start();
  assert.equal(status.listening, true);
  assert.equal(
    status.advertising,
    null,
    "nothing is said until there is an address worth saying",
  );
  mine.service.stop();
});

test("a workspace that stops beaconing disappears rather than lingering", async () => {
  const wire = bus();
  const changes: any[][] = [];
  const mine = createDiscoveryService({
    instanceId: "mine",
    onChange: (peers) => changes.push(peers),
    beaconMs: 10_000,
    ttlMs: 20,
    createSocket: (() => wire.create()) as any,
  });
  const theirs = workspace("theirs", wire);
  try {
    mine.start();
    theirs.service.start();
    theirs.service.advertise({
      name: "Theirs",
      code: "THEIRS01",
      url: "http://192.168.1.42:8765",
    });
    assert.equal(mine.peers().length, 1);

    // Their laptop closes, so the beacons stop and the last one ages out.
    theirs.service.stop();
    await new Promise((resolve) => setTimeout(resolve, 40));
    assert.deepEqual(
      mine.peers(),
      [],
      "a workspace nobody can reach must not stay on the list",
    );
    assert.deepEqual(changes.at(-1), [], "and the interface is told it went");
  } finally {
    mine.stop();
    theirs.service.stop();
  }
});

test("a packet that is not one of ours is dropped rather than believed", () => {
  const wire = bus();
  const mine = workspace("mine", wire);
  mine.service.start();
  const socket = wire.sockets[0];
  const deliver = (payload: unknown) =>
    socket.emit(
      "message",
      Buffer.from(
        typeof payload === "string" ? payload : JSON.stringify(payload),
      ),
      { address: "192.168.1.99" },
    );

  deliver("not json at all");
  deliver({ id: "x", url: "http://192.168.1.99:8765" }); // no magic
  deliver({ magic: "vibe-kanban/discovery@1" }); // nothing in it
  deliver({
    magic: "vibe-kanban/discovery@1",
    id: "x",
    url: "javascript:alert(1)",
  });
  deliver({
    magic: "vibe-kanban/discovery@1",
    id: "x",
    url: "file:///etc/passwd",
  });
  socket.emit("message", Buffer.alloc(4096), { address: "192.168.1.99" });
  assert.deepEqual(mine.service.peers(), []);

  // And a name cannot carry markup or control characters into the interface.
  deliver({
    magic: "vibe-kanban/discovery@1",
    id: "sneaky",
    name: "<script>alert(1)</script>",
    url: "http://192.168.1.99:8765",
  });
  assert.equal(mine.service.peers()[0].name, "scriptalert(1)/script");
  mine.service.stop();
});

test("a beacon carries an address and a name, never a roster or a secret", () => {
  const wire = bus();
  const mine = workspace("mine", wire);
  const theirs = workspace("theirs", wire);
  try {
    mine.service.start();
    theirs.service.start();
    theirs.service.advertise({
      name: "Theirs",
      code: "THEIRS01",
      url: "http://192.168.1.42:8765",
    });

    // What actually went onto the wire.
    const beacon = JSON.parse(wire.sockets[1].sent[0].body);
    // A code names the workspace; it is derived from its identity and carries nothing about anyone in it.
    assert.deepEqual(Object.keys(beacon).sort(), [
      "code",
      "id",
      "magic",
      "name",
      "requiresInvite",
      "url",
    ]);

    // And what a receiver keeps: still no people, no tokens, nothing about the work.
    assert.deepEqual(Object.keys(mine.service.peers()[0]).sort(), [
      "address",
      "code",
      "firstSeen",
      "id",
      "lastSeen",
      "name",
      "requiresInvite",
      "url",
    ]);
  } finally {
    mine.service.stop();
    theirs.service.stop();
  }
});

test("this machine's own LAN address is what a phone on the same wifi would open", () => {
  const addresses = lanAddresses();
  for (const entry of addresses) {
    assert.match(entry.address, /^\d{1,3}(\.\d{1,3}){3}$/);
    assert.doesNotMatch(
      entry.address,
      /^127\./,
      "loopback is not a LAN address",
    );
  }
  const url = lanUrl(8765);
  if (url) assert.match(url, /^http:\/\/\d{1,3}(\.\d{1,3}){3}:8765$/);
  else
    assert.equal(
      addresses.length,
      0,
      "no URL only when the machine has no LAN interface",
    );
});
