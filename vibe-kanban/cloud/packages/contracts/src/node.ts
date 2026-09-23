/**
 * Signing and verification, for the two peers that run on Node.
 *
 * The cloud signs every command with an ed25519 key it never sends anywhere; the connector verifies with the
 * public half it received at enrollment. The connector signs the session challenge with its own device key; the
 * cloud verifies with the public half it stored at enrollment. Neither side ever holds the other's private key,
 * so a compromised cloud database still cannot forge a device, and a stolen laptop still cannot forge a command.
 */
import {
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  randomUUID,
  sign,
  timingSafeEqual,
  verify,
} from 'node:crypto';
import { commandSigningPayload, canonicalJson } from './security/canonical';
import type { CommandEnvelope, UnsignedCommandEnvelope } from './protocol/command';

export type KeyPairPem = {
  publicKey: string;
  privateKey: string;
};

export const generateSigningKeyPair = (): KeyPairPem => {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');

  return {
    publicKey: publicKey.export({ type: 'spki', format: 'pem' }).toString(),
    privateKey: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
  };
};

export const signPayload = (payload: string, privateKeyPem: string): string =>
  sign(null, Buffer.from(payload, 'utf8'), createPrivateKey(privateKeyPem)).toString('base64');

export const verifyPayload = (
  payload: string,
  signature: string,
  publicKeyPem: string,
): boolean => {
  try {
    return verify(
      null,
      Buffer.from(payload, 'utf8'),
      createPublicKey(publicKeyPem),
      Buffer.from(signature, 'base64'),
    );
  } catch {
    // A malformed key or signature is a failed verification, not a crash: the caller is about to refuse the
    // message either way, and throwing here would turn a hostile input into an unhandled rejection.
    return false;
  }
};

export const signCommand = (
  command: UnsignedCommandEnvelope,
  privateKeyPem: string,
): CommandEnvelope =>
  ({
    ...command,
    signature: signPayload(commandSigningPayload({ ...command }), privateKeyPem),
  }) as CommandEnvelope;

export const verifyCommandSignature = (
  command: CommandEnvelope,
  publicKeyPem: string,
): boolean =>
  verifyPayload(
    commandSigningPayload(command as unknown as Record<string, unknown>),
    command.signature,
    publicKeyPem,
  );

/** A session challenge nonce. 128 bits from the platform CSPRNG, carried as a UUID for readability in logs. */
export const createChallengeNonce = (): string => randomUUID();

export const signChallenge = (nonce: string, devicePrivateKeyPem: string): string =>
  signPayload(canonicalJson({ nonce }), devicePrivateKeyPem);

export const verifyChallenge = (
  nonce: string,
  signature: string,
  devicePublicKeyPem: string,
): boolean => verifyPayload(canonicalJson({ nonce }), signature, devicePublicKeyPem);

/** Constant-time comparison for opaque tokens, so a rejected token leaks nothing about how close it was. */
export const secureEquals = (left: string, right: string): boolean => {
  const a = Buffer.from(left, 'utf8');
  const b = Buffer.from(right, 'utf8');

  return a.length === b.length && timingSafeEqual(a, b);
};
