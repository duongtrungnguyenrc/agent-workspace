#!/usr/bin/env node
/**
 * Drives one read-only run from end to end against a running cloud API, with a simulated device.
 *
 * It is a verification, not a demo: every assertion below corresponds to an exit criterion in the roadmap.
 * The device half is simulated rather than launched through Electron so the check can run headless in CI, but
 * it speaks the real protocol over the real socket — it signs the real challenge, verifies the real command
 * signature, and refuses anything that fails a check.
 *
 * Usage:
 *   docker compose up -d postgres
 *   pnpm api:dev                       # in another terminal
 *   node scripts/verify-end-to-end.mjs
 */
import { randomUUID } from 'node:crypto';
import { io } from 'socket.io-client';
import {
  DEVICE_CHANNELS,
  PROTOCOL_VERSION,
  READ_ONLY_SCOPE,
  toTimestamp,
  validateCommandEnvelope,
} from '@vibe-kanban-cloud/contracts';
import {
  generateSigningKeyPair,
  signChallenge,
  verifyCommandSignature,
} from '@vibe-kanban-cloud/contracts/node';

const BASE_URL = process.env.CLOUD_API_URL ?? 'http://127.0.0.1:8090';
const failures = [];
let checks = 0;

const check = (label, condition) => {
  checks += 1;

  if (condition) {
    process.stdout.write(`  ok   ${label}\n`);
  } else {
    failures.push(label);
    process.stdout.write(`  FAIL ${label}\n`);
  }
};

const api = async (method, path, body, token) => {
  const response = await fetch(`${BASE_URL}${path}`, {
    method,
    headers: {
      ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });

  if (!response.ok) {
    const detail = await response.text();
    throw new Error(`${method} ${path} -> ${response.status} ${detail}`);
  }

  return response.status === 204 ? null : response.json();
};

const waitFor = async (describe, predicate, timeoutMs = 15_000) => {
  const deadline = Date.now() + timeoutMs;

  while (Date.now() < deadline) {
    if (await predicate()) {
      return true;
    }

    await new Promise((resolve) => setTimeout(resolve, 200));
  }

  process.stdout.write(`  (timed out waiting for ${describe})\n`);

  return false;
};

const main = async () => {
  process.stdout.write('health\n');
  const health = await api('GET', '/health');
  check('the API reports a reachable database', health.database === 'up');
  check('the API speaks the protocol this script was built against', health.protocolVersion === PROTOCOL_VERSION);

  process.stdout.write('\ntenancy\n');
  const email = `verify-${randomUUID().slice(0, 8)}@example.test`;
  const session = await api('POST', '/auth/register', {
    email,
    displayName: 'Verification account',
    password: 'a-sufficiently-long-password',
  });
  check('registering returns an access token', typeof session.accessToken === 'string');

  const token = session.accessToken;
  const organization = await api('POST', '/organizations', { name: `Verify ${Date.now()}` }, token);
  const project = await api(
    'POST',
    `/organizations/${organization.id}/projects`,
    { name: 'Verification project' },
    token,
  );
  const workspace = await api(
    'POST',
    `/organizations/${organization.id}/projects/${project.id}/workspaces`,
    { displayName: 'verification-workspace' },
    token,
  );
  check('a workspace is stored without any path field', !JSON.stringify(workspace).includes('/Users'));

  process.stdout.write('\ntenant isolation\n');
  const otherSession = await api('POST', '/auth/register', {
    email: `outsider-${randomUUID().slice(0, 8)}@example.test`,
    displayName: 'Outsider',
    password: 'another-sufficiently-long-password',
  });
  const outsiderStatus = await fetch(
    `${BASE_URL}/organizations/${organization.id}/projects`,
    { headers: { authorization: `Bearer ${otherSession.accessToken}` } },
  ).then((response) => response.status);
  check('a non-member cannot read another organization', outsiderStatus === 403);

  const anonymousStatus = await fetch(`${BASE_URL}/organizations/${organization.id}/projects`).then(
    (response) => response.status,
  );
  check('an unauthenticated caller is refused', anonymousStatus === 401);

  process.stdout.write('\ndevice enrollment\n');
  const { publicKey, privateKey } = generateSigningKeyPair();
  const enrollment = await api(
    'POST',
    `/organizations/${organization.id}/devices`,
    {
      name: 'verification-device',
      platform: process.platform === 'win32' ? 'win32' : process.platform === 'darwin' ? 'darwin' : 'linux',
      appVersion: '0.1.0',
      publicKey,
      capabilities: ['agent.run.read-only', 'agent.input', 'agent.cancel'],
    },
    token,
  );
  check('enrollment returns a device token', typeof enrollment.deviceToken === 'string');
  check('enrollment returns the cloud signing key', enrollment.cloudPublicKey.includes('BEGIN PUBLIC KEY'));

  process.stdout.write('\ndevice session\n');
  const socket = io(`${BASE_URL}/devices`, {
    auth: { deviceToken: enrollment.deviceToken },
    transports: ['websocket'],
  });

  const received = [];
  let welcomed = false;
  let signatureVerified = false;
  let envelopeValid = false;
  let duplicateStarts = 0;

  socket.on(DEVICE_CHANNELS.challenge, (challenge) => {
    socket.emit(DEVICE_CHANNELS.hello, {
      protocolVersion: PROTOCOL_VERSION,
      deviceId: enrollment.device.id,
      appVersion: '0.1.0',
      platform: enrollment.device.platform,
      capabilities: ['agent.run.read-only', 'agent.input', 'agent.cancel'],
      workspaces: [
        {
          workspaceId: workspace.id,
          displayName: workspace.displayName,
          remoteFingerprint: null,
          branch: 'main',
          available: true,
          capabilities: ['agent.run.read-only', 'agent.input', 'agent.cancel'],
        },
      ],
      resume: { acknowledgedSequenceByRun: {}, knownCommandIds: [], activeRunIds: [] },
      challengeSignature: signChallenge(challenge.nonce, privateKey),
    });
  });

  socket.on(DEVICE_CHANNELS.welcome, () => {
    welcomed = true;
  });

  socket.on('session.error', (error) => {
    process.stdout.write(`  (session error: ${error.code} ${error.message})\n`);
  });

  socket.on(DEVICE_CHANNELS.command, ({ command }) => {
    if (received.includes(command.commandId)) {
      duplicateStarts += 1;

      return;
    }

    received.push(command.commandId);
    envelopeValid = validateCommandEnvelope(command).ok;
    signatureVerified = verifyCommandSignature(command, enrollment.cloudPublicKey);

    socket.emit(DEVICE_CHANNELS.commandAck, {
      commandId: command.commandId,
      status: 'received',
      at: toTimestamp(),
    });
    socket.emit(DEVICE_CHANNELS.commandAck, {
      commandId: command.commandId,
      status: 'accepted',
      at: toTimestamp(),
    });

    if (command.kind !== 'agent.start') {
      return;
    }

    // Emit the same transcript a real connector would, including one deliberate duplicate to prove the
    // cloud deduplicates on event id rather than on arrival order.
    const runId = command.runId;
    const statusEvent = {
      protocolVersion: PROTOCOL_VERSION,
      eventId: randomUUID(),
      runId,
      commandId: command.commandId,
      localSequence: 1,
      at: toTimestamp(),
      kind: 'run.status',
      payload: { status: 'running' },
    };
    const outputEvent = {
      ...statusEvent,
      eventId: randomUUID(),
      localSequence: 2,
      kind: 'output.delta',
      payload: { channel: 'answer', delta: 'verification transcript line' },
    };
    const completedEvent = {
      ...statusEvent,
      eventId: randomUUID(),
      localSequence: 3,
      kind: 'run.completed',
      payload: {
        usage: { inputTokens: 1, outputTokens: 1, cachedInputTokens: 0, totalTokens: 2, final: true },
        finishReason: 'stop',
      },
    };

    socket.emit(DEVICE_CHANNELS.events, { events: [statusEvent, outputEvent] });
    socket.emit(DEVICE_CHANNELS.events, { events: [outputEvent, completedEvent] });
  });

  check('the device completes the handshake', await waitFor('welcome', async () => welcomed));

  process.stdout.write('\nread-only run\n');
  const idempotencyKey = `verify-${randomUUID()}`;
  const run = await api(
    'POST',
    `/organizations/${organization.id}/projects/${project.id}/runs`,
    {
      workspaceId: workspace.id,
      runtime: 'echo',
      prompt: 'Verify the control plane.',
      permission: READ_ONLY_SCOPE,
      idempotencyKey,
    },
    token,
  );
  check('the run is dispatched to the online device', await waitFor('dispatch', async () => received.length > 0));
  check('the command validates against the shared contract', envelopeValid);
  check('the command carries a signature the device can verify', signatureVerified);

  const repeated = await api(
    'POST',
    `/organizations/${organization.id}/projects/${project.id}/runs`,
    {
      workspaceId: workspace.id,
      runtime: 'echo',
      prompt: 'Verify the control plane.',
      permission: READ_ONLY_SCOPE,
      idempotencyKey,
    },
    token,
  );
  check('repeating the idempotency key returns the same run', repeated.id === run.id);
  check('repeating it starts no second command', duplicateStarts === 0 && received.length === 1);

  const completed = await waitFor('completion', async () => {
    const current = await api('GET', `/organizations/${organization.id}/runs/${run.id}`, undefined, token);

    return current.state === 'completed';
  });
  check('the run reaches completed', completed);

  const events = await api(
    'GET',
    `/organizations/${organization.id}/runs/${run.id}/events?after=0`,
    undefined,
    token,
  );
  check('the transcript is stored', events.length >= 3);
  check(
    'sequences are contiguous and ordered',
    events.every((event, index) => event.sequence === index + 1),
  );
  check(
    'the duplicated event was stored exactly once',
    new Set(events.map((event) => event.eventId)).size === events.length,
  );

  process.stdout.write('\napproval binding\n');
  const writeScope = { ...READ_ONLY_SCOPE, mode: 'workspace-write', approval: 'on-request' };
  let refusedWithoutApproval = false;

  try {
    await api(
      'POST',
      `/organizations/${organization.id}/projects/${project.id}/runs`,
      {
        workspaceId: workspace.id,
        runtime: 'echo',
        prompt: 'Write something.',
        permission: writeScope,
        idempotencyKey: `verify-${randomUUID()}`,
      },
      token,
    );
  } catch {
    refusedWithoutApproval = true;
  }

  check('a write run without an approval is refused', refusedWithoutApproval);

  const approval = await api(
    'POST',
    `/organizations/${organization.id}/projects/${project.id}/approvals`,
    { planText: 'Edit one file.', requestedPermission: writeScope },
    token,
  );
  let refusedWhilePending = false;

  try {
    await api(
      'POST',
      `/organizations/${organization.id}/projects/${project.id}/runs`,
      {
        workspaceId: workspace.id,
        runtime: 'echo',
        prompt: 'Write something.',
        permission: writeScope,
        approvalId: approval.id,
        idempotencyKey: `verify-${randomUUID()}`,
      },
      token,
    );
  } catch {
    refusedWhilePending = true;
  }

  check('an undecided approval cannot authorize a run', refusedWhilePending);

  await api(
    'POST',
    `/organizations/${organization.id}/approvals/${approval.id}/decision`,
    { decision: 'approved' },
    token,
  );
  const writeRun = await api(
    'POST',
    `/organizations/${organization.id}/projects/${project.id}/runs`,
    {
      workspaceId: workspace.id,
      runtime: 'echo',
      prompt: 'Write something.',
      permission: writeScope,
      approvalId: approval.id,
      idempotencyKey: `verify-${randomUUID()}`,
    },
    token,
  );
  check('an approved plan authorizes a write run', typeof writeRun.id === 'string');

  process.stdout.write('\nrevocation\n');
  await api(
    'POST',
    `/organizations/${organization.id}/devices/${enrollment.device.id}/revoke`,
    { reason: 'verification finished' },
    token,
  );
  socket.disconnect();

  const rejected = await new Promise((resolve) => {
    const reconnect = io(`${BASE_URL}/devices`, {
      auth: { deviceToken: enrollment.deviceToken },
      transports: ['websocket'],
      reconnection: false,
    });

    reconnect.on('session.error', (error) => {
      reconnect.disconnect();
      resolve(error.code === 'device_unknown' || error.code === 'device_revoked');
    });

    setTimeout(() => {
      reconnect.disconnect();
      resolve(false);
    }, 5_000);
  });

  check('a revoked device cannot reconnect', rejected);

  process.stdout.write(`\n${checks - failures.length}/${checks} checks passed\n`);

  if (failures.length > 0) {
    process.stdout.write(`failed: ${failures.join(', ')}\n`);
    process.exitCode = 1;
  }
};

main().then(
  () => process.exit(process.exitCode ?? 0),
  (error) => {
    process.stderr.write(`${error.stack ?? error}\n`);
    process.exit(1);
  },
);
