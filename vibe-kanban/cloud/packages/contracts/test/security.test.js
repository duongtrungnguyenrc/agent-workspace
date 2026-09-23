const assert = require('node:assert/strict');
const { describe, it } = require('node:test');
const contracts = require('../dist/index.js');
const nodeContracts = require('../dist/node.js');
const { VALID_COMMANDS } = require('./fixtures.js');

describe('canonical json', () => {
  it('serializes the same object identically regardless of key order', () => {
    assert.equal(
      contracts.canonicalJson({ b: 1, a: { d: 2, c: 3 } }),
      contracts.canonicalJson({ a: { c: 3, d: 2 }, b: 1 }),
    );
  });

  it('drops undefined members rather than encoding them', () => {
    assert.equal(contracts.canonicalJson({ a: 1, b: undefined }), '{"a":1}');
  });

  it('keeps array positions stable when a member is undefined', () => {
    assert.equal(contracts.canonicalJson([1, undefined, 3]), '[1,null,3]');
  });

  it('collapses negative zero so signatures do not depend on it', () => {
    assert.equal(contracts.canonicalJson({ a: -0 }), contracts.canonicalJson({ a: 0 }));
  });

  it('refuses a value it cannot represent deterministically', () => {
    assert.throws(() => contracts.canonicalJson({ a: Number.NaN }), TypeError);
  });

  it('excludes the signature from the bytes a signature covers', () => {
    const payload = contracts.commandSigningPayload({ a: 1, signature: 'anything' });
    assert.equal(payload.includes('signature'), false);
  });
});

describe('command signing', () => {
  const cloud = nodeContracts.generateSigningKeyPair();
  const other = nodeContracts.generateSigningKeyPair();
  const { signature, ...unsigned } = VALID_COMMANDS.readOnlyStart;

  it('verifies a command it signed', () => {
    const signed = nodeContracts.signCommand(unsigned, cloud.privateKey);
    assert.equal(nodeContracts.verifyCommandSignature(signed, cloud.publicKey), true);
  });

  it('refuses a command signed by a different key', () => {
    const signed = nodeContracts.signCommand(unsigned, other.privateKey);
    assert.equal(nodeContracts.verifyCommandSignature(signed, cloud.publicKey), false);
  });

  it('refuses a command whose payload was edited after signing', () => {
    const signed = nodeContracts.signCommand(unsigned, cloud.privateKey);
    const tampered = {
      ...signed,
      permission: { ...signed.permission, mode: 'full-workspace' },
    };

    assert.equal(nodeContracts.verifyCommandSignature(tampered, cloud.publicKey), false);
  });

  it('refuses a command redirected to another device', () => {
    const signed = nodeContracts.signCommand(unsigned, cloud.privateKey);
    const redirected = {
      ...signed,
      target: { ...signed.target, deviceId: '00000000-0000-4000-8000-000000000000' },
    };

    assert.equal(nodeContracts.verifyCommandSignature(redirected, cloud.publicKey), false);
  });

  it('signs deterministically, so a redelivered command is byte-identical', () => {
    const first = nodeContracts.signCommand(unsigned, cloud.privateKey);
    const second = nodeContracts.signCommand({ ...unsigned }, cloud.privateKey);

    assert.equal(first.signature, second.signature);
  });

  it('treats a malformed signature as a failed check rather than an exception', () => {
    assert.equal(
      nodeContracts.verifyCommandSignature({ ...unsigned, signature: 'not-base64!!' }, cloud.publicKey),
      false,
    );
  });
});

describe('device challenge', () => {
  const device = nodeContracts.generateSigningKeyPair();

  it('accepts the nonce the device actually signed', () => {
    const nonce = nodeContracts.createChallengeNonce();
    const signature = nodeContracts.signChallenge(nonce, device.privateKey);

    assert.equal(nodeContracts.verifyChallenge(nonce, signature, device.publicKey), true);
  });

  it('refuses a signature replayed from an earlier challenge', () => {
    const signature = nodeContracts.signChallenge(
      nodeContracts.createChallengeNonce(),
      device.privateKey,
    );

    assert.equal(
      nodeContracts.verifyChallenge(nodeContracts.createChallengeNonce(), signature, device.publicKey),
      false,
    );
  });
});

describe('redaction', () => {
  it('masks a value whose key names a secret', () => {
    assert.equal(contracts.redact({ apiKey: 'abc123' }).apiKey, contracts.REDACTED);
    assert.equal(contracts.redact({ Authorization: 'Bearer abc' }).Authorization, contracts.REDACTED);
  });

  it('masks a credential that arrives under an innocent key', () => {
    const output = contracts.redact({
      delta: 'export TOKEN=sk-abcdefghijklmnopqrstuvwxyz012345 && run',
    });

    assert.equal(contracts.containsSecret(output), false);
    assert.ok(output.delta.includes(contracts.REDACTED));
  });

  it('masks a private key block spanning multiple lines', () => {
    const body = [
      '-----BEGIN OPENSSH PRIVATE KEY-----',
      'b3BlbnNzaC1rZXktdjEAAAAA',
      '-----END OPENSSH PRIVATE KEY-----',
    ].join('\n');

    assert.equal(contracts.containsSecret(contracts.redact({ stdout: body })), false);
  });

  it('reaches secrets nested inside arrays and objects', () => {
    const output = contracts.redact({
      events: [{ payload: { delta: 'ghp_0123456789abcdefghij0123456789' } }],
    });

    assert.equal(contracts.containsSecret(output), false);
  });

  it('leaves ordinary text untouched', () => {
    assert.equal(contracts.redact({ delta: 'nothing to hide' }).delta, 'nothing to hide');
  });
});

describe('audit-critical events', () => {
  it('protects outcome and approval events from cache pruning', () => {
    assert.equal(contracts.isAuditCritical('run.completed'), true);
    assert.equal(contracts.isAuditCritical('approval.requested'), true);
    assert.equal(contracts.isAuditCritical('output.delta'), false);
  });
});
