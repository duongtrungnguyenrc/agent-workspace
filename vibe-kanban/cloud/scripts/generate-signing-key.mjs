#!/usr/bin/env node
/**
 * Prints an ed25519 keypair in the escaped form `.env` can hold.
 *
 * The private half signs every command the cloud issues; the public half is handed to each device at
 * enrollment so it can verify what it receives. Generate once per environment and keep the private half out of
 * version control.
 */
import { generateKeyPairSync } from 'node:crypto';

const { publicKey, privateKey } = generateKeyPairSync('ed25519');
const escape = (pem) => pem.toString().trim().replace(/\n/g, '\\n');

process.stdout.write(
  [
    `COMMAND_SIGNING_PRIVATE_KEY=${escape(privateKey.export({ type: 'pkcs8', format: 'pem' }))}`,
    `COMMAND_SIGNING_PUBLIC_KEY=${escape(publicKey.export({ type: 'spki', format: 'pem' }))}`,
    '',
  ].join('\n'),
);
