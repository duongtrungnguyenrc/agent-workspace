import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname } from "node:path";
import {
  createCipheriv,
  createDecipheriv,
  randomBytes,
  randomUUID,
} from "node:crypto";
import { masterKeyPath } from "./config.ts";
import { registerSensitiveValue } from "../gateway/security.ts";

const ALGORITHM = "aes-256-gcm";
const KEY_VERSION = 1;

function decodeConfiguredKey(value: string) {
  const trimmed = value.trim();
  const decoded = /^[A-Fa-f0-9]{64}$/.test(trimmed)
    ? Buffer.from(trimmed, "hex")
    : /^[A-Za-z0-9+/]+={0,2}$/.test(trimmed)
      ? Buffer.from(trimmed, "base64")
      : Buffer.alloc(0);
  if (decoded.length !== 32)
    throw new Error(
      "VIBE_KANBAN_MASTER_KEY must be a 32-byte base64 or 64-character hex key",
    );
  return decoded;
}

export function loadMasterKey(
  options: { create?: boolean; path?: string } = {},
) {
  if (process.env.VIBE_KANBAN_MASTER_KEY)
    return {
      key: decodeConfiguredKey(process.env.VIBE_KANBAN_MASTER_KEY),
      source: "environment" as const,
      path: null,
    };
  const path = options.path || masterKeyPath();
  if (existsSync(path)) {
    const key = Buffer.from(readFileSync(path, "utf8").trim(), "base64");
    if (key.length !== 32)
      throw new Error(`invalid Vibe Kanban master key at ${path}`);
    return { key, source: "file" as const, path };
  }
  if (!options.create) return null;
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const key = randomBytes(32);
  writeFileSync(path, `${key.toString("base64")}\n`, {
    encoding: "utf8",
    mode: 0o600,
    flag: "wx",
  });
  chmodSync(path, 0o600);
  return { key, source: "file" as const, path };
}

function encrypt(secret: string, key: Buffer) {
  const nonce = randomBytes(12);
  const cipher = createCipheriv(ALGORITHM, key, nonce);
  const ciphertext = Buffer.concat([
    cipher.update(secret, "utf8"),
    cipher.final(),
  ]);
  return {
    ciphertext: ciphertext.toString("base64"),
    nonce: nonce.toString("base64"),
    authTag: cipher.getAuthTag().toString("base64"),
  };
}

function decrypt(row: any, key: Buffer) {
  try {
    const decipher = createDecipheriv(
      row.algorithm,
      key,
      Buffer.from(row.nonce, "base64"),
    );
    decipher.setAuthTag(Buffer.from(row.auth_tag, "base64"));
    return Buffer.concat([
      decipher.update(Buffer.from(row.ciphertext, "base64")),
      decipher.final(),
    ]).toString("utf8");
  } catch {
    throw new Error(
      "credential cannot be decrypted; the master key is missing or does not match this workspace",
    );
  }
}

function hint(secret: string) {
  if (secret.length < 8) return "configured";
  return `${secret.slice(0, 3)}...${secret.slice(-4)}`;
}

function publicCredential(row: any) {
  return {
    id: row.id,
    label: row.label,
    present: true,
    version: row.key_version,
    hint: row.secret_hint,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function createCredentialVault(
  db: any,
  options: { keyPath?: string } = {},
) {
  const keyOptions = { path: options.keyPath };
  const rows = () =>
    db
      .prepare(
        "SELECT * FROM gateway_credentials ORDER BY label COLLATE NOCASE",
      )
      .all();
  const requireKey = (create = false) => {
    const loaded = loadMasterKey({ ...keyOptions, create });
    if (!loaded) throw new Error("credential master key is unavailable");
    return loaded;
  };
  const getRow = (id: string) => {
    const row = db
      .prepare("SELECT * FROM gateway_credentials WHERE id = ?")
      .get(id);
    if (!row) throw new Error("credential not found");
    return row;
  };

  return {
    status() {
      const loaded = loadMasterKey(keyOptions);
      const stored = rows();
      let valid = Boolean(loaded) || stored.length === 0;
      let error = "";
      if (loaded && stored.length) {
        try {
          decrypt(stored[0], loaded.key);
        } catch (reason) {
          valid = false;
          error = reason instanceof Error ? reason.message : String(reason);
        }
      } else if (!loaded && stored.length) {
        valid = false;
        error = "credential master key is unavailable";
      }
      return {
        available: Boolean(loaded),
        valid,
        error,
        source: loaded?.source || "missing",
        credentialCount: stored.length,
      };
    },
    list() {
      return rows().map(publicCredential);
    },
    upsert(input: { id?: string; label?: string; secret?: string }) {
      const secret = String(input.secret || "");
      const label = String(input.label || "").trim();
      if (!label) throw new Error("credential label is required");
      if (!secret) throw new Error("credential secret is required");
      const id = String(input.id || randomUUID());
      const current = db
        .prepare("SELECT created_at FROM gateway_credentials WHERE id = ?")
        .get(id) as any;
      const at = new Date().toISOString();
      const sealed = encrypt(secret, requireKey(true).key);
      db.prepare(
        `INSERT INTO gateway_credentials(id, label, ciphertext, nonce, auth_tag, algorithm, key_version, secret_hint, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET label=excluded.label, ciphertext=excluded.ciphertext, nonce=excluded.nonce, auth_tag=excluded.auth_tag,
          algorithm=excluded.algorithm, key_version=excluded.key_version, secret_hint=excluded.secret_hint, updated_at=excluded.updated_at`,
      ).run(
        id,
        label,
        sealed.ciphertext,
        sealed.nonce,
        sealed.authTag,
        ALGORITHM,
        KEY_VERSION,
        hint(secret),
        current?.created_at || at,
        at,
      );
      registerSensitiveValue(secret);
      return publicCredential(getRow(id));
    },
    remove(id: string) {
      const result = db
        .prepare("DELETE FROM gateway_credentials WHERE id = ?")
        .run(id);
      if (!result.changes) throw new Error("credential not found");
      return { deleted: true, id };
    },
    resolve(id: string) {
      const secret = decrypt(getRow(id), requireKey(false).key);
      registerSensitiveValue(secret);
      return secret;
    },
    async withCredential<T>(
      id: string,
      action: (secret: string) => Promise<T> | T,
    ) {
      const secret = decrypt(getRow(id), requireKey(false).key);
      registerSensitiveValue(secret);
      return await action(secret);
    },
    test(id: string) {
      const value = decrypt(getRow(id), requireKey(false).key);
      return { ok: value.length > 0, checkedAt: new Date().toISOString() };
    },
    rotate() {
      if (process.env.VIBE_KANBAN_MASTER_KEY)
        throw new Error(
          "rotate the externally managed VIBE_KANBAN_MASTER_KEY outside Vibe Kanban",
        );
      const loaded = requireKey(false);
      if (!loaded.path)
        throw new Error("file-backed master key is required for rotation");
      const plaintext = rows().map((row: any) => ({
        row,
        secret: decrypt(row, loaded.key),
      }));
      const nextKey = randomBytes(32);
      const temporary = `${loaded.path}.next`;
      const previous = `${loaded.path}.previous`;
      rmSync(temporary, { force: true });
      writeFileSync(temporary, `${nextKey.toString("base64")}\n`, {
        encoding: "utf8",
        mode: 0o600,
        flag: "wx",
      });
      db.exec("BEGIN IMMEDIATE");
      try {
        for (const { row, secret } of plaintext) {
          const sealed = encrypt(secret, nextKey);
          db.prepare(
            "UPDATE gateway_credentials SET ciphertext=?, nonce=?, auth_tag=?, key_version=key_version+1, updated_at=? WHERE id=?",
          ).run(
            sealed.ciphertext,
            sealed.nonce,
            sealed.authTag,
            new Date().toISOString(),
            row.id,
          );
        }
        rmSync(previous, { force: true });
        renameSync(loaded.path, previous);
        renameSync(temporary, loaded.path);
        chmodSync(loaded.path, 0o600);
        db.exec("COMMIT");
      } catch (error) {
        try {
          db.exec("ROLLBACK");
        } catch {
          /* The commit may already have completed. */
        }
        if (existsSync(previous)) {
          rmSync(loaded.path, { force: true });
          renameSync(previous, loaded.path);
        }
        rmSync(temporary, { force: true });
        throw error;
      }
      return {
        rotated: true,
        credentialCount: plaintext.length,
        path: loaded.path,
        previousKeyPath: previous,
      };
    },
  };
}
