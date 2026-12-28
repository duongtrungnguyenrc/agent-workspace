import { test } from "node:test";
import assert from "node:assert/strict";
import { api } from "../../../../ui/src/lib/api.ts";

test("workspace access reports proxy failures and rejects malformed successes without exposing raw responses", async (t) => {
  let response = new Response(null, { status: 500 });
  t.mock.method(globalThis, "fetch", async () => response);
  await assert.rejects(api.securityStatus(), /workspace API.*500/i);
  response = new Response("<html>private proxy response</html>", { status: 502 });
  await assert.rejects(api.login("fixture"), /workspace API.*502/i);
  response = new Response("{}");
  await assert.rejects(api.securityStatus(), /workspace API/i);
  response = new Response('{"authenticated":false}');
  await assert.rejects(api.login("fixture"), /workspace API/i);
  response = new Response('{"error":"invalid password"}', { status: 401 });
  await assert.rejects(api.login("fixture"), /^Error: invalid password$/);
  response = new Response('{"authenticated":true}');
  assert.equal((await api.login("fixture")).authenticated, true);
});
