import { app, safeStorage } from 'electron';
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { dirname, join } from 'node:path';

/**
 * Secrets at rest on the device.
 *
 * `safeStorage` puts the operating system's credential store in front of the file: Keychain on macOS, DPAPI on
 * Windows, the desktop secret service on Linux. Where that is unavailable — a headless Linux box with no
 * keyring — the fallback is a 0600 file holding a random key, which is weaker and says so, rather than silently
 * writing the secret in plain text.
 */
export class SecureStoreService {
  private readonly directory: string;

  private fallbackKey: Buffer | null = null;

  constructor(directory = join(app.getPath('userData'), 'secure')) {
    this.directory = directory;
    mkdirSync(this.directory, { recursive: true, mode: 0o700 });
  }

  get encryptionAvailable(): boolean {
    try {
      return safeStorage.isEncryptionAvailable();
    } catch {
      return false;
    }
  }

  read<T>(name: string): T | null {
    const path = this.pathFor(name);

    if (!existsSync(path)) {
      return null;
    }

    const raw = readFileSync(path);

    try {
      const plaintext = this.encryptionAvailable
        ? safeStorage.decryptString(raw)
        : this.decryptWithFallback(raw);

      return JSON.parse(plaintext) as T;
    } catch {
      // A store that cannot be decrypted is treated as absent rather than fatal: the usual cause is a keychain
      // that moved with the user's profile, and the recovery is to enroll again, not to fail to start.
      return null;
    }
  }

  write(name: string, value: unknown): void {
    const plaintext = JSON.stringify(value);
    const encrypted = this.encryptionAvailable
      ? safeStorage.encryptString(plaintext)
      : this.encryptWithFallback(plaintext);
    const path = this.pathFor(name);
    const temporary = `${path}.tmp`;

    // Write then rename, so an interrupted write cannot leave a half-written credential behind.
    writeFileSync(temporary, encrypted, { mode: 0o600 });
    renameSync(temporary, path);
    chmodSync(path, 0o600);
  }

  clear(name: string): void {
    const path = this.pathFor(name);

    if (existsSync(path)) {
      writeFileSync(path, Buffer.alloc(0), { mode: 0o600 });
    }
  }

  /** The key the local cache encrypts payloads with. Created once, stored the same way as everything else. */
  cacheKey(): Buffer {
    const existing = this.read<{ key: string }>('cache-key');

    if (existing) {
      return Buffer.from(existing.key, 'base64');
    }

    const key = randomBytes(32);
    this.write('cache-key', { key: key.toString('base64') });

    return key;
  }

  private pathFor(name: string): string {
    const path = join(this.directory, `${name}.bin`);
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });

    return path;
  }

  private loadFallbackKey(): Buffer {
    if (this.fallbackKey) {
      return this.fallbackKey;
    }

    const path = join(this.directory, 'fallback.key');

    if (existsSync(path)) {
      this.fallbackKey = Buffer.from(readFileSync(path, 'utf8').trim(), 'base64');
    } else {
      this.fallbackKey = randomBytes(32);
      writeFileSync(path, `${this.fallbackKey.toString('base64')}\n`, { mode: 0o600 });
    }

    return this.fallbackKey;
  }

  private encryptWithFallback(plaintext: string): Buffer {
    const { createCipheriv } = require('node:crypto') as typeof import('node:crypto');
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', this.loadFallbackKey(), iv);
    const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);

    return Buffer.concat([iv, cipher.getAuthTag(), ciphertext]);
  }

  private decryptWithFallback(payload: Buffer): string {
    const { createDecipheriv } = require('node:crypto') as typeof import('node:crypto');
    const iv = payload.subarray(0, 12);
    const tag = payload.subarray(12, 28);
    const decipher = createDecipheriv('aes-256-gcm', this.loadFallbackKey(), iv);
    decipher.setAuthTag(tag);

    return Buffer.concat([decipher.update(payload.subarray(28)), decipher.final()]).toString('utf8');
  }
}
