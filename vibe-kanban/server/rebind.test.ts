import assert from "node:assert/strict";
import { createServer } from "node:http";
import test from "node:test";
import { Server as SocketServer } from "socket.io";
import { io as socketClient } from "socket.io-client";
import { createRebinder } from "./rebind.ts";

function freePort() {
  return 9900 + Math.floor(Math.random() * 90);
}

/**
 * The bug this exists to prevent: with a websocket attached, `server.close()` never calls back, because an upgraded
 * connection is no longer one the HTTP server is tracking. Waiting for it left the workspace listening on nothing.
 */
test("the listener moves even while a websocket is attached", async () => {
  const port = freePort();
  const server = createServer((_req, res) => res.end("ok"));
  const io = new SocketServer(server);
  await new Promise<void>((resolve) =>
    server.listen(port, "127.0.0.1", resolve),
  );
  const client = socketClient(`http://127.0.0.1:${port}`, {
    transports: ["websocket"],
    reconnection: false,
  });
  await new Promise<void>((resolve) => client.on("connect", () => resolve()));

  const rebinder = createRebinder({
    server,
    port,
    disconnectClients: () => io.disconnectSockets(true),
  });

  try {
    const moved = await Promise.race([
      rebinder.move("127.0.0.1", "0.0.0.0"),
      new Promise<never>((_resolve, reject) =>
        setTimeout(() => reject(new Error("the move hung")), 5_000),
      ),
    ]);
    assert.deepEqual(moved, { host: "0.0.0.0", moved: true });

    // And it is actually answering on the new address rather than merely claiming to.
    const answer = await fetch(`http://127.0.0.1:${port}/`);
    assert.equal(await answer.text(), "ok");
  } finally {
    client.close();
    io.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test("moving nowhere is not a move", async () => {
  const port = freePort();
  const server = createServer((_req, res) => res.end("ok"));
  await new Promise<void>((resolve) =>
    server.listen(port, "127.0.0.1", resolve),
  );
  const rebinder = createRebinder({ server, port });
  try {
    assert.deepEqual(await rebinder.move("127.0.0.1", "127.0.0.1"), {
      host: "127.0.0.1",
      moved: false,
    });
    assert.equal(await (await fetch(`http://127.0.0.1:${port}/`)).text(), "ok");
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test("an address that cannot be taken leaves the workspace on the one it had", async () => {
  const port = freePort();
  const server = createServer((_req, res) => res.end("ok"));
  await new Promise<void>((resolve) =>
    server.listen(port, "127.0.0.1", resolve),
  );
  const rebinder = createRebinder({ server, port, retries: 0 });

  try {
    await assert.rejects(
      () => rebinder.move("127.0.0.1", "203.0.113.1"),
      /EADDRNOTAVAIL|EINVAL|EADDRINUSE/,
      "an address this machine does not have cannot be taken",
    );
    // The important half: it came back rather than being left unreachable.
    assert.equal(
      await (await fetch(`http://127.0.0.1:${port}/`)).text(),
      "ok",
      "a failed move must not strand the workspace with no listener",
    );
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test("an address held for a moment is waited for rather than given up on", async () => {
  const port = freePort();
  const squatter = createServer((_req, res) => res.end("squatter"));
  await new Promise<void>((resolve) =>
    squatter.listen(port, "0.0.0.0", resolve),
  );

  const server = createServer((_req, res) => res.end("ok"));
  const rebinder = createRebinder({
    server,
    port,
    retries: 20,
    retryDelayMs: 50,
  });
  // Let go of the address shortly after the move starts, the way the kernel does.
  setTimeout(() => squatter.close(), 200);

  try {
    const moved = await Promise.race([
      rebinder.move("127.0.0.1", "0.0.0.0"),
      new Promise<never>((_resolve, reject) =>
        setTimeout(() => reject(new Error("gave up too early")), 5_000),
      ),
    ]);
    assert.equal(moved.moved, true);
    assert.equal(await (await fetch(`http://127.0.0.1:${port}/`)).text(), "ok");
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
