import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { createLocalProjectAuthority } from "./local-project-authority.ts";
import { createMachineCredentials } from "./machine-credentials.ts";
import { applySddMigrations } from "./migrations.ts";
import { writeTransaction } from "./transaction.ts";

function fixture() {
  const db = new DatabaseSync(":memory:");
  writeTransaction(db, () => applySddMigrations(db));
  const identity = createLocalProjectAuthority(db);
  const pins = {
    policy: { id: "policy-1", revision: 1, contentHash: "a".repeat(64) },
    configuration: { id: "config-1", revision: 1, contentHash: "b".repeat(64) },
  };
  identity.putProject({ id: "project-1", ...pins });
  identity.putProject({ id: "project-2", ...pins });
  return { db, identity, pins };
}

test("permissions are action- and project-scoped, and revocation is immediate", (t) => {
  const { db, identity, pins } = fixture();
  t.after(() => db.close());
  identity.createActor({ id: "reviewer-1", kind: "human" });
  identity.createActor({ id: "runner-1", kind: "runner" });
  assert.equal(identity.grantRole("runner-1", "project-1", "approver"), false);

  identity.grantRole("reviewer-1", "project-1", "project_admin");
  assert.deepEqual(
    identity.authorize("reviewer-1", "project-1", "policy.configure"),
    pins,
  );
  assert.equal(
    identity.approvalAuthority.resolve("reviewer-1", "project-1"),
    undefined,
  );

  identity.grantRole("reviewer-1", "project-1", "approver");
  assert.deepEqual(
    identity.approvalAuthority.resolve("reviewer-1", "project-1"),
    pins,
  );
  assert.equal(
    identity.approvalAuthority.resolve("reviewer-1", "project-2"),
    undefined,
  );
  assert.equal(
    identity.authorize("reviewer-1", "project-1", "evidence.verify"),
    undefined,
  );

  identity.revokeRole("reviewer-1", "project-1", "approver");
  assert.equal(
    identity.approvalAuthority.resolve("reviewer-1", "project-1"),
    undefined,
  );
  identity.disableActor("reviewer-1");
  assert.equal(
    identity.authorize("reviewer-1", "project-1", "policy.configure"),
    undefined,
  );
});

test("machine credentials enforce expiry, project and action scope, and revocation", (t) => {
  const { db, identity } = fixture();
  t.after(() => db.close());
  identity.createActor({ id: "agent-1", kind: "agent" });
  identity.createActor({ id: "runner-1", kind: "runner" });
  const credentials = createMachineCredentials(db);
  const expiresAt = "2100-01-01T00:00:00Z";
  const request = { actorId: "agent-1", projectId: "project-1", expiresAt };
  assert.throws(
    () => credentials.issue({ ...request, actions: ["ticket.approve"] }),
    /scope/,
  );
  assert.throws(
    () => credentials.issue({ ...request, actions: ["evidence.verify"] }),
    /scope/,
  );
  assert.throws(
    () =>
      credentials.issue({
        ...request,
        actions: ["project.read"],
        expiresAt: "2000-01-01T00:00:00Z",
      }),
    /expiry/,
  );

  const agent = credentials.issue({
    ...request,
    actions: ["proposal.prepare"],
  });
  assert.deepEqual(
    credentials.authenticate(agent.token, "project-1", "proposal.prepare"),
    {
      id: "agent-1",
      kind: "agent",
      credentialId: agent.id,
    },
  );
  assert.equal(
    credentials.authenticate(agent.token, "project-2", "proposal.prepare"),
    undefined,
  );
  assert.equal(
    credentials.authenticate(agent.token, "project-1", "project.read"),
    undefined,
  );
  assert.equal(credentials.revoke(agent.id, "project-2"), false);
  assert.equal(credentials.revoke(agent.id, "project-1"), true);
  assert.equal(
    credentials.authenticate(agent.token, "project-1", "proposal.prepare"),
    undefined,
  );

  const runner = credentials.issue({
    ...request,
    actorId: "runner-1",
    actions: ["evidence.verify"],
  });
  assert.equal(
    credentials.authenticate(runner.token, "project-1", "evidence.verify")
      ?.kind,
    "runner",
  );
  const stored = db
    .prepare("SELECT token_hash FROM sdd_machine_credentials WHERE id = ?")
    .get(runner.id);
  assert.match(String(stored?.token_hash), /^[a-f0-9]{64}$/);
  assert.notEqual(stored?.token_hash, runner.token);
  db.prepare(
    "UPDATE sdd_machine_credentials SET expires_at = ? WHERE id = ?",
  ).run("2000-01-01T00:00:00.000Z", runner.id);
  assert.equal(
    credentials.authenticate(runner.token, "project-1", "evidence.verify"),
    undefined,
  );
});
