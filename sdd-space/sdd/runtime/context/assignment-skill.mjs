import { createHash } from "node:crypto";
import { closeSync, constants, fstatSync, openSync, readSync, realpathSync } from "node:fs";
import { join, relative } from "node:path";
import { fail } from "../../../cli/errors.mjs";
import { SKILL_NAME_PATTERN } from "../../../cli/workflow-document.mjs";
import { redactSensitiveValue } from "../../../server/security/redaction.ts";
import { skillsDir, workspaceRoot } from "../../../workspace/paths.mjs";

export function readAssignmentSkill(name, policy, identity) {
  if (typeof name !== "string" || !SKILL_NAME_PATTERN.test(name)) fail("Invalid skill name");
  if (!policy.context_skills?.includes(name)) fail("Skill is not allowed by the execution policy");
  const maxBytes = Math.min(8192, policy.context_max_bytes);
  const bytes = readSkillBytes(name, maxBytes);
  if (bytes.length > maxBytes) fail("Skill context exceeds its byte limit");
  let text;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    fail("Skill context requires UTF-8 text");
  }
  if (text.includes("\0")) fail("Skill context requires UTF-8 text");
  const content = redactSensitiveValue(text);
  const revision = createHash("sha256").update(content).digest("hex");
  const response = { ...identity, name, revision, content };
  if (Buffer.byteLength(JSON.stringify(response)) > maxBytes) fail("Skill context exceeds its byte limit");
  return response;
}

function readSkillBytes(name, maxBytes) {
  let fd;
  try {
    const file = join(realpathSync(workspaceRoot), relative(workspaceRoot, skillsDir), name, "SKILL.md");
    if (realpathSync(file) !== file) fail("Skill path must not contain symlinks");
    fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    if (!fstatSync(fd).isFile()) fail("Skill path must be a regular file");
    const buffer = Buffer.alloc(maxBytes + 1);
    let offset = 0;
    while (offset < buffer.length) {
      const count = readSync(fd, buffer, offset, buffer.length - offset, offset);
      if (count === 0) break;
      offset += count;
    }
    return buffer.subarray(0, offset);
  } catch {
    fail("Could not read a regular installed skill document without symlinks");
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}
