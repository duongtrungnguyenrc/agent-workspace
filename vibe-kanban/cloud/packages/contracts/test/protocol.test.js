const assert = require('node:assert/strict');
const { describe, it } = require('node:test');
const contracts = require('../dist/index.js');
const {
  VALID_COMMANDS,
  INVALID_COMMANDS,
  VALID_EVENTS,
  INVALID_EVENTS,
} = require('./fixtures.js');

describe('command envelope validation', () => {
  for (const [name, command] of Object.entries(VALID_COMMANDS)) {
    it(`accepts ${name}`, () => {
      const result = contracts.validateCommandEnvelope(command);
      assert.equal(result.ok, true, JSON.stringify(result.errors));
    });
  }

  for (const [name, command] of Object.entries(INVALID_COMMANDS)) {
    it(`refuses ${name}`, () => {
      assert.equal(contracts.validateCommandEnvelope(command).ok, false);
    });
  }

  it('names the missing approval binding when a write command carries none', () => {
    const result = contracts.validateCommandEnvelope(INVALID_COMMANDS.writeWithoutApproval);
    assert.equal(result.ok, false);
    assert.ok(result.errors.some((error) => error.includes('approval binding')));
  });
});

describe('event envelope validation', () => {
  for (const [name, event] of Object.entries(VALID_EVENTS)) {
    it(`accepts ${name}`, () => {
      const result = contracts.validateDeviceEvent(event);
      assert.equal(result.ok, true, JSON.stringify(result.errors));
    });
  }

  for (const [name, event] of Object.entries(INVALID_EVENTS)) {
    it(`refuses ${name}`, () => {
      assert.equal(contracts.validateDeviceEvent(event).ok, false);
    });
  }
});

describe('command expiry', () => {
  it('treats the expiry instant itself as expired', () => {
    assert.equal(
      contracts.isCommandExpired(VALID_COMMANDS.readOnlyStart, new Date('2026-09-23T10:05:00.000Z')),
      true,
    );
  });

  it('accepts a command still inside its window', () => {
    assert.equal(
      contracts.isCommandExpired(VALID_COMMANDS.readOnlyStart, new Date('2026-09-23T10:04:59.999Z')),
      false,
    );
  });
});

describe('capability negotiation', () => {
  const policy = {
    supportedCapabilities: ['agent.run.read-only', 'agent.input', 'agent.cancel'],
    minimumAppVersion: '0.2.0',
  };

  it('returns the intersection of what both sides support', () => {
    const result = contracts.negotiateSession(
      {
        protocolVersion: 1,
        appVersion: '0.3.1',
        capabilities: ['agent.run.read-only', 'agent.cancel', 'artifact.upload'],
      },
      policy,
    );

    assert.equal(result.ok, true);
    assert.deepEqual([...result.session.capabilities].sort(), ['agent.cancel', 'agent.run.read-only']);
  });

  it('refuses a connector below the minimum build', () => {
    const result = contracts.negotiateSession(
      { protocolVersion: 1, appVersion: '0.1.9', capabilities: ['agent.run.read-only'] },
      policy,
    );

    assert.equal(result.ok, false);
    assert.equal(result.error.code, 'protocol_unsupported');
  });

  it('refuses an unsupported protocol version', () => {
    const result = contracts.negotiateSession(
      { protocolVersion: 99, appVersion: '1.0.0', capabilities: ['agent.run.read-only'] },
      policy,
    );

    assert.equal(result.ok, false);
    assert.equal(result.error.code, 'protocol_unsupported');
  });

  it('refuses a device with no overlapping capability', () => {
    const result = contracts.negotiateSession(
      { protocolVersion: 1, appVersion: '1.0.0', capabilities: ['artifact.upload'] },
      policy,
    );

    assert.equal(result.ok, false);
    assert.equal(result.error.code, 'capability_mismatch');
  });

  it('compares versions numerically rather than lexically', () => {
    assert.equal(contracts.compareVersions('0.10.0', '0.9.0') > 0, true);
    assert.equal(contracts.compareVersions('1.2', '1.2.0'), 0);
  });
});

describe('permission scope', () => {
  const readOnly = contracts.READ_ONLY_SCOPE;

  it('treats a wider filesystem mode as an escalation', () => {
    assert.equal(
      contracts.isPermissionEscalation(readOnly, { ...readOnly, mode: 'workspace-write' }),
      true,
    );
  });

  it('treats opened network access as an escalation on its own', () => {
    assert.equal(
      contracts.isPermissionEscalation(readOnly, { ...readOnly, network: 'enabled' }),
      true,
    );
  });

  it('treats secret access as an escalation on its own', () => {
    assert.equal(contracts.isPermissionEscalation(readOnly, { ...readOnly, secrets: true }), true);
  });

  it('does not treat a narrower scope as an escalation', () => {
    const wide = { mode: 'full-workspace', network: 'enabled', approval: 'never', secrets: true };
    assert.equal(contracts.isPermissionEscalation(wide, readOnly), false);
  });

  it('requires local confirmation for anything beyond a read-only restricted run', () => {
    assert.equal(contracts.requiresLocalConfirmation(readOnly), false);
    assert.equal(contracts.requiresLocalConfirmation({ ...readOnly, mode: 'workspace-write' }), true);
    assert.equal(contracts.requiresLocalConfirmation({ ...readOnly, network: 'enabled' }), true);
    assert.equal(contracts.requiresLocalConfirmation({ ...readOnly, secrets: true }), true);
  });
});

describe('state machines', () => {
  it('lets an interrupted run resume rather than die', () => {
    assert.equal(contracts.canTransitionRun('interrupted', 'running'), true);
    assert.equal(contracts.canTransitionRun('completed', 'running'), false);
  });

  it('never lets a rejected or expired command become work', () => {
    assert.equal(contracts.isCommandTerminal('rejected'), true);
    assert.equal(contracts.isCommandTerminal('expired'), true);
    assert.equal(contracts.canTransitionCommand('expired', 'accepted'), false);
  });

  it('returns an expired lease to the queue', () => {
    assert.equal(contracts.canTransitionExecutionLease('expired', 'pending'), true);
    assert.equal(contracts.canTransitionExecutionLease('completed', 'running'), false);
  });

  it('makes revocation final', () => {
    assert.equal(contracts.canTransitionDevice('revoked', 'online'), false);
    assert.equal(contracts.canTransitionDevice('online', 'revoked'), true);
  });

  it('refuses an invalid transition loudly', () => {
    assert.throws(
      () => contracts.assertTransition('run', 'completed', 'running', contracts.canTransitionRun),
      /invalid run transition: completed -> running/,
    );
  });
});
