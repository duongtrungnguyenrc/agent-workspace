import { createHash } from "node:crypto";
import { constants, createReadStream, createWriteStream } from "node:fs";
import {
  chmod,
  link,
  lstat,
  mkdir,
  mkdtemp,
  open,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { dirname, join } from "node:path";
import { backup, DatabaseSync } from "node:sqlite";
import { pipeline } from "node:stream/promises";
import { createArtifactBlobs } from "../vibe-kanban/sdd/filesystem/artifact-blobs.ts";

const databaseName = "vibe-kanban.sqlite";
const artifactName = "sdd-artifacts";
const manifestName = "bundle.json";
const sha256 = /^[a-f0-9]{64}$/;

function inspectDatabase(path, includeArtifacts = false) {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    const checks = db.prepare("PRAGMA integrity_check").all();
    if (checks.length !== 1 || checks[0].integrity_check !== "ok") {
      throw new Error("SQLite backup failed its integrity check");
    }
    if (!includeArtifacts) return [];
    const exists = db
      .prepare(
        "SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'sdd_artifacts'",
      )
      .get();
    if (!exists) return [];
    const rows = db
      .prepare(
        "SELECT DISTINCT hash, size FROM sdd_artifacts ORDER BY hash, size",
      )
      .all();
    if (
      rows.some(
        ({ hash, size }) =>
          typeof hash !== "string" ||
          !sha256.test(hash) ||
          !Number.isSafeInteger(size) ||
          size < 0,
      )
    ) {
      throw new Error("SQLite artifact metadata is invalid");
    }
    return rows;
  } finally {
    db.close();
  }
}

async function snapshot(source, target) {
  const db = new DatabaseSync(source, { readOnly: true });
  try {
    db.exec("PRAGMA busy_timeout = 5000");
    await backup(db, target);
    await chmod(target, 0o600);
  } finally {
    db.close();
  }
}

async function checksum(path) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest("hex");
}

async function copyArtifacts(rows, from, to) {
  if (rows.length === 0) return;
  if (!(await lstat(from)).isDirectory())
    throw new Error("Artifact source must be a directory");
  const source = createArtifactBlobs(from);
  const target = createArtifactBlobs(to);
  for (const { hash, size } of rows) {
    const bytes = source.read(hash);
    if (bytes.byteLength !== size || target.put(bytes) !== hash) {
      throw new Error("Artifact backup failed its integrity check");
    }
  }
}

async function readBackupFile(path) {
  const file = await open(
    path,
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  );
  try {
    if (!(await file.stat()).isFile())
      throw new Error("Backup input must be a regular file");
    return file;
  } catch (error) {
    await file.close();
    throw error;
  }
}

async function withNewDirectory(path, action) {
  await mkdir(path, { mode: 0o700 });
  try {
    return await action();
  } catch (error) {
    await rm(path, { recursive: true, force: true });
    throw error;
  }
}

export async function backupDatabase(source, destination) {
  const temporaryDirectory = await mkdtemp(
    join(dirname(destination), ".vk-backup-"),
  );
  try {
    const copy = join(temporaryDirectory, "snapshot.sqlite");
    await snapshot(source, copy);
    inspectDatabase(copy);
    // A hard link publishes the complete snapshot and refuses to replace an existing backup.
    await link(copy, destination);
  } finally {
    await rm(temporaryDirectory, { recursive: true });
  }
}

export async function backupWorkspace(source, destination) {
  await withNewDirectory(destination, async () => {
    const database = join(destination, databaseName);
    await snapshot(source, database);
    await copyArtifacts(
      inspectDatabase(database, true),
      join(dirname(source), artifactName),
      join(destination, artifactName),
    );
    // The marker is written only after the database and all referenced artifacts pass verification.
    await writeFile(
      join(destination, manifestName),
      JSON.stringify({
        schemaVersion: 1,
        databaseHash: await checksum(database),
      }) + "\n",
      { flag: "wx", mode: 0o600 },
    );
  });
}

export async function restoreWorkspace(bundle, destination) {
  const manifestFile = await readBackupFile(join(bundle, manifestName));
  let manifest;
  try {
    if ((await manifestFile.stat()).size > 4096)
      throw new Error("Invalid backup bundle manifest");
    manifest = JSON.parse(await readFile(manifestFile, "utf8"));
  } finally {
    await manifestFile.close();
  }
  if (
    manifest?.schemaVersion !== 1 ||
    typeof manifest.databaseHash !== "string" ||
    !sha256.test(manifest.databaseHash)
  ) {
    throw new Error("Invalid backup bundle manifest");
  }
  await withNewDirectory(destination, async () => {
    const database = join(destination, databaseName);
    const source = await readBackupFile(join(bundle, databaseName));
    try {
      await pipeline(
        source.createReadStream({ autoClose: false }),
        createWriteStream(database, { flags: "wx", mode: 0o600 }),
      );
    } finally {
      await source.close();
    }
    if ((await checksum(database)) !== manifest.databaseHash) {
      throw new Error("Backup database hash does not match its manifest");
    }
    await copyArtifacts(
      inspectDatabase(database, true),
      join(bundle, artifactName),
      join(destination, artifactName),
    );
  });
}
