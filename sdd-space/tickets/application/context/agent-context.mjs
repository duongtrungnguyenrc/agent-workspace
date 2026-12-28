import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { closeSync, constants, fstatSync, openSync, readSync, realpathSync } from "node:fs";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { fail } from "../../../cli/errors.mjs";
import { redactSensitiveValue } from "../../../server/security/redaction.ts";
import { workspaceRoot } from "../../../workspace/paths.mjs";
import { excerptText } from "../../persistence/ticket-versions.ts";
import { ticketKnowledgeSearch, ticketWithGuidance } from "../ticket-service.mjs";

const codeBytes = 8 * 1024;

export function contextGit(cwd, ...args) {
  try {
    return execFileSync("git", ["--literal-pathspecs", ...args], {
      cwd,
      encoding: "utf8",
      maxBuffer: 1024 * 1024,
      timeout: 5000,
      stdio: ["ignore", "pipe", "ignore"],
    });
  } catch {
    fail("Agent context could not read Git evidence for this checkout");
  }
}

function within(root, path) {
  const rel = relative(root, path);
  return rel !== ".." && !rel.startsWith(".." + sep) && !isAbsolute(rel);
}

function readSource(file, pinSource) {
  let fd;
  try {
    fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const initial = fstatSync(fd);
    if (!initial.isFile()) fail("Agent context requires a regular source file");
    const buffer = Buffer.alloc(codeBytes + 1);
    let bytes = 0;
    while (bytes < buffer.length) {
      const count = readSync(fd, buffer, bytes, buffer.length - bytes, bytes);
      if (!count) break;
      bytes += count;
    }
    let source_sha256;
    if (pinSource) {
      const hash = createHash("sha256").update(buffer.subarray(0, bytes));
      const chunk = Buffer.alloc(64 * 1024);
      let offset = bytes;
      while (offset < initial.size) {
        const count = readSync(fd, chunk, 0, Math.min(chunk.length, initial.size - offset), offset);
        if (!count) fail("Source changed while reading");
        hash.update(chunk.subarray(0, count));
        offset += count;
      }
      const current = fstatSync(fd);
      if (initial.size !== current.size || initial.ctimeMs !== current.ctimeMs) fail("Source changed while reading");
      source_sha256 = hash.digest("hex");
    }
    if (buffer.subarray(0, bytes).includes(0)) fail("Agent context requires a text source file");
    return {
      content: buffer.subarray(0, Math.min(bytes, codeBytes)).toString("utf8"),
      truncated: bytes > codeBytes,
      ...(pinSource && { source_sha256 }),
    };
  } catch {
    fail("Agent context could not read a regular text source file");
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

export function readCode(path, checkout, role, baseCommit, pinSource = false) {
  const workspace = realpathSync.native(workspaceRoot);
  let directory;
  try {
    directory = realpathSync.native(resolve(workspace, checkout ?? "."));
  } catch {
    fail("Agent context checkout does not exist");
  }
  if (!within(workspace, directory)) fail("Agent context checkout must be inside the workspace");
  const [rootPath, head, branch] = contextGit(directory, "rev-parse", "--show-toplevel", "HEAD", "--abbrev-ref", "HEAD")
    .trimEnd()
    .split(/\r?\n/);
  if (!head || !branch) fail("Missing Git branch or commit");
  const root = realpathSync.native(rootPath);
  if (!within(workspace, root)) fail("Agent context Git root must be inside the workspace");
  if (typeof path !== "string" || !path || path.includes("\0") || path.includes("\\") || isAbsolute(path)) {
    fail("Agent context requires a repository-relative source path");
  }
  const file = resolve(root, path);
  const gitPath = relative(root, file).split(sep).join("/");
  if (
    gitPath !== path ||
    !within(root, file) ||
    !/^100(?:644|755) [0-9a-f]+ 0\t/.test(contextGit(root, "ls-files", "--stage", "--", gitPath))
  ) {
    fail("Agent context requires a tracked regular file inside the checkout");
  }
  try {
    if (realpathSync.native(file) !== file) fail("Symlink paths are outside the agent context scope");
  } catch {
    fail("Agent context source must exist at its tracked path without symlinks");
  }
  const source = readSource(file, pinSource);
  const diff =
    role === "review"
      ? Buffer.from(contextGit(root, "diff", "--no-ext-diff", "--no-textconv", baseCommit ?? head, "--", gitPath))
      : null;
  return {
    checkout: relative(workspace, root).split(sep).join("/") || ".",
    head,
    branch,
    path: gitPath,
    ...source,
    ...(diff ? { diff: diff.subarray(0, codeBytes).toString("utf8"), diff_truncated: diff.length > codeBytes } : {}),
  };
}

export function validateAgentContextQuery(query) {
  if (typeof query !== "string" || !query.trim() || query.length > 1000) {
    fail("Agent context requires a query of at most 1000 characters");
  }
}

// Hooks and direct callers invoke the same operation through the workspace tools.
export function ticketAgentContext(db, id, { query, path, checkout, role, stepScoped, includeExcerpt = true }, baseCommit, pinSource = false) {
  if (!["implementation", "review"].includes(role)) fail("Agent context role must be implementation or review");
  validateAgentContextQuery(query);
  const ticket = ticketWithGuidance(db, id);
  if (ticket.type !== "task") fail("Agent context requires a task ticket");
  const managed = ticket.events.some((e) => e.type === "ticket.runtime_work_enrolled");
  const data = ticketKnowledgeSearch(db, ticket.id, {
    query,
    limit: 5,
    max_bytes: managed ? 4096 : 8192,
    view: managed ? "current" : "history",
  });
  const knowledge = managed
    ? {
        results: data.heads.map(({ id, ...head }) => ({ ...head, ticket_id: id })),
        check: data.check,
        unresolved_contradictions: data.check.open,
        truncated: Boolean(data.cursor),
      }
    : data;
  // The active checklist item replaces the plan, including copies returned by graph search.
  if (stepScoped && !managed) {
    for (const result of knowledge.results) {
      if (result.ticket_id === ticket.id) delete result.snapshot.execution_plan;
    }
  }
  // The search API may return its first result even when that result exceeds the budget.
  const results = knowledge.results.filter((result) => Buffer.byteLength(JSON.stringify(result)) <= 8192);
  return redactSensitiveValue({
    role,
    ticket: {
      id: ticket.id,
      revision_id: ticket.knowledge_revisions[0]?.revision_id ?? null,
      approved_revision_id: ticket.approved_knowledge_revision_id ?? null,
      stage: ticket.workflow?.stage?.key ?? null,
      ...(baseCommit
        ? {
            specification_excerpt: excerptText(ticket.specification, 1500),
            ...(!stepScoped && { execution_plan_excerpt: excerptText(ticket.execution_plan, 1500) }),
          }
        : {}),
    },
    knowledge: {
      ...(managed && { check: data.check, next: data.next }),
      results,
      query,
      unresolved_contradictions: knowledge.unresolved_contradictions,
      truncated: knowledge.truncated || results.length < knowledge.results.length,
    },
    code: readCode(path, checkout, includeExcerpt ? role : undefined, baseCommit, pinSource),
  });
}
