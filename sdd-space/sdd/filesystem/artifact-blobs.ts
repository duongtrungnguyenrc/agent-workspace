import { createHash, randomUUID } from "node:crypto";
import {
  closeSync,
  constants,
  fsyncSync,
  fstatSync,
  linkSync,
  mkdirSync,
  openSync,
  readFileSync,
  realpathSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";

export const maxArtifactBytes = 8 * 1024 * 1024;
export function artifactDigest(bytes: Uint8Array) {
  return createHash("sha256").update(bytes).digest("hex");
}

export function createArtifactBlobs(directory: string) {
  mkdirSync(directory, { mode: 0o700, recursive: true });
  const root = realpathSync(directory);

  function key(hash: string) {
    if (!/^[0-9a-f]{64}$/.test(hash)) throw new Error("Invalid artifact hash");
    return join(root, hash);
  }

  function read(hash: string) {
    const fd = openSync(key(hash), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const stat = fstatSync(fd);
      if (!stat.isFile() || stat.size > maxArtifactBytes) throw new Error("Artifact blob is invalid");
      const data = readFileSync(fd);
      if (data.byteLength > maxArtifactBytes || artifactDigest(data) !== hash) {
        throw new Error("Artifact content hash does not match");
      }
      return data;
    } finally {
      closeSync(fd);
    }
  }

  return {
    put(bytes: Uint8Array) {
      if (bytes.byteLength > maxArtifactBytes) throw new Error("Artifact exceeds the size limit");
      const hash = artifactDigest(bytes);
      const target = key(hash);
      const temporary = join(root, `.upload-${randomUUID()}`);
      const fd = openSync(temporary, "wx", 0o600);
      try {
        writeFileSync(fd, bytes);
        fsyncSync(fd);
        try {
          linkSync(temporary, target);
          // Node cannot flush directory handles on Windows. The blob itself
          // was flushed before publishing the link.
          if (process.platform !== "win32") {
            const directoryFd = openSync(root, "r");
            try {
              fsyncSync(directoryFd);
            } finally {
              closeSync(directoryFd);
            }
          }
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
          read(hash);
        }
      } finally {
        closeSync(fd);
        unlinkSync(temporary);
      }
      return hash;
    },
    read,
  };
}
