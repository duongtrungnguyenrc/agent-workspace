import {
  closeSync,
  fstatSync,
  openSync,
  constants,
  readFileSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import type { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import { id } from "../contracts/v0.ts";
import {
  createLocalHumanCredentials,
  localTokenFormat,
} from "../persistence/local-human-credentials.ts";

const credential = z.strictObject({
  projectId: id,
  token: z.string().regex(localTokenFormat),
});

function writeSession<T>(
  file: string,
  projectId: string,
  issue: (publish: (token: string) => void) => T,
) {
  const descriptor = openSync(file, "wx", 0o600);
  try {
    return issue((token) => {
      writeFileSync(descriptor, JSON.stringify({ projectId, token }) + "\n");
    });
  } catch (error) {
    unlinkSync(file);
    throw error;
  } finally {
    closeSync(descriptor);
  }
}

export function provisionLocalSession(
  db: DatabaseSync,
  projectId: string,
  file: string,
) {
  return writeSession(file, projectId, (publish) =>
    createLocalHumanCredentials(db).provisionOwner(projectId, publish),
  );
}

export function provisionMemberSession(
  db: DatabaseSync,
  admin: z.output<typeof credential>,
  handle: string,
  role: string,
  file: string,
) {
  return writeSession(file, admin.projectId, (publish) =>
    createLocalHumanCredentials(db).provisionMember(
      admin,
      handle,
      role,
      publish,
    ),
  );
}

export function readLocalSession(file: string) {
  const descriptor = openSync(
    file,
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  );
  try {
    const stat = fstatSync(descriptor);
    if (
      !stat.isFile() ||
      stat.size > 4096 ||
      (process.platform !== "win32" &&
        ((stat.mode & 0o077) !== 0 ||
          (process.getuid !== undefined && stat.uid !== process.getuid())))
    ) {
      throw new Error(
        "Select a private local credential file owned by the current user",
      );
    }
    return credential.parse(JSON.parse(readFileSync(descriptor, "utf8")));
  } finally {
    closeSync(descriptor);
  }
}
