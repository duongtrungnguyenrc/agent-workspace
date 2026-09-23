/**
 * The canonical fixtures. Both planes are expected to accept every `VALID_*` message and refuse every `INVALID_*`
 * one, which is what makes "the cloud and the connector implement the same protocol" a testable claim rather than
 * a convention.
 */
const ORGANIZATION_ID = '1b2c1e8a-5a1a-4b0f-9f2a-5a0d3c7e1f01';
const PROJECT_ID = '2c3d2f9b-6b2b-4c1a-8a3b-6b1e4d8f2a02';
const USER_ID = '3d4e3a0c-7c3c-4d2b-9b4c-7c2f5e9a3b03';
const DEVICE_ID = '4e5f4b1d-8d4d-4e3c-8c5d-8d3a6f0b4c04';
const WORKSPACE_ID = '5f605c2e-9e5e-4f4d-9d6e-9e4b7a1c5d05';
const RUN_ID = '60715d3f-af6f-4a5e-8e7f-af5c8b2d6e06';
const COMMAND_ID = '71826e40-b070-4b6f-9f80-b06d9c3e7f07';
const APPROVAL_ID = '82937f51-c181-4c70-8091-c17e0d4f8a08';
const EVENT_ID = '93a48062-d292-4d81-91a2-d28f1e5a9b09';
const CORRELATION_ID = 'a4b59173-e3a3-4e92-82b3-e3902f6b0c0a';

const READ_ONLY_START = {
  protocolVersion: 1,
  commandId: COMMAND_ID,
  idempotencyKey: 'run:60715d3f:start:1',
  kind: 'agent.start',
  runId: RUN_ID,
  issuedAt: '2026-09-23T10:00:00.000Z',
  expiresAt: '2026-09-23T10:05:00.000Z',
  actor: { organizationId: ORGANIZATION_ID, projectId: PROJECT_ID, userId: USER_ID },
  target: { deviceId: DEVICE_ID, workspaceId: WORKSPACE_ID },
  permission: { mode: 'read-only', network: 'restricted', approval: 'untrusted', secrets: false },
  correlation: { correlationId: CORRELATION_ID },
  payload: {
    runtime: 'echo',
    prompt: 'Summarize the open questions on this ticket.',
    instructionFiles: ['AGENTS.md'],
    skills: [],
  },
  signature: 'placeholder',
};

const WRITE_START = {
  ...READ_ONLY_START,
  permission: { mode: 'workspace-write', network: 'restricted', approval: 'on-request', secrets: false },
  approval: {
    approvalId: APPROVAL_ID,
    planRevision: 'sha256:8f1c0d2e',
    approvedBy: USER_ID,
    approvedAt: '2026-09-23T09:58:00.000Z',
  },
};

const OUTPUT_EVENT = {
  protocolVersion: 1,
  eventId: EVENT_ID,
  runId: RUN_ID,
  commandId: COMMAND_ID,
  localSequence: 1,
  at: '2026-09-23T10:00:01.000Z',
  kind: 'output.delta',
  payload: { channel: 'answer', delta: 'Reading the ticket.' },
};

module.exports = {
  ids: {
    ORGANIZATION_ID,
    PROJECT_ID,
    USER_ID,
    DEVICE_ID,
    WORKSPACE_ID,
    RUN_ID,
    COMMAND_ID,
    APPROVAL_ID,
    EVENT_ID,
    CORRELATION_ID,
  },
  VALID_COMMANDS: {
    readOnlyStart: READ_ONLY_START,
    writeStart: WRITE_START,
    input: {
      ...READ_ONLY_START,
      kind: 'agent.input',
      idempotencyKey: 'run:60715d3f:input:1',
      payload: { requestId: 'q-1', text: 'yes' },
    },
    cancel: {
      ...READ_ONLY_START,
      kind: 'agent.cancel',
      idempotencyKey: 'run:60715d3f:cancel:1',
      payload: { reason: 'operator cancelled', force: false },
    },
  },
  INVALID_COMMANDS: {
    writeWithoutApproval: {
      ...READ_ONLY_START,
      permission: {
        mode: 'workspace-write',
        network: 'restricted',
        approval: 'on-request',
        secrets: false,
      },
    },
    absoluteInstructionPath: {
      ...READ_ONLY_START,
      payload: { ...READ_ONLY_START.payload, instructionFiles: ['/etc/passwd'] },
    },
    escapingInstructionPath: {
      ...READ_ONLY_START,
      payload: { ...READ_ONLY_START.payload, instructionFiles: ['../../.ssh/id_ed25519'] },
    },
    windowsAbsolutePath: {
      ...READ_ONLY_START,
      payload: { ...READ_ONLY_START.payload, instructionFiles: ['C:\\Users\\me\\.aws\\credentials'] },
    },
    expiryBeforeIssue: {
      ...READ_ONLY_START,
      expiresAt: '2026-09-23T09:59:00.000Z',
    },
    unknownProtocol: { ...READ_ONLY_START, protocolVersion: 99 },
    unsignedCommand: (() => {
      const { signature, ...rest } = READ_ONLY_START;
      return rest;
    })(),
  },
  VALID_EVENTS: {
    output: OUTPUT_EVENT,
    status: {
      ...OUTPUT_EVENT,
      eventId: 'b5c6a284-f4b4-4fa3-93c4-f4a13a7c1d0b',
      localSequence: 2,
      kind: 'run.status',
      payload: { status: 'running' },
    },
    completed: {
      ...OUTPUT_EVENT,
      eventId: 'c6d7b395-a5c5-4ab4-84d5-a5b24b8d2e0c',
      localSequence: 3,
      kind: 'run.completed',
      payload: {
        usage: {
          inputTokens: 12,
          outputTokens: 30,
          cachedInputTokens: 0,
          totalTokens: 42,
          final: true,
        },
        finishReason: 'stop',
      },
    },
  },
  INVALID_EVENTS: {
    absoluteChangedPath: {
      ...OUTPUT_EVENT,
      kind: 'workspace.changed',
      payload: { paths: ['/Users/me/project/src/index.ts'] },
    },
    zeroSequence: { ...OUTPUT_EVENT, localSequence: 0 },
    unknownKind: { ...OUTPUT_EVENT, kind: 'run.exploded' },
  },
};
