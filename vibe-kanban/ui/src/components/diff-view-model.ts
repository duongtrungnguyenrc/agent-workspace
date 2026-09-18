export type DiffLine = {
  kind: "context" | "added" | "removed" | "meta";
  text: string;
  oldLine: number | null;
  newLine: number | null;
};
export type DiffHunk = { header: string; lines: DiffLine[] };
export type DiffFile = {
  path: string;
  oldPath: string | null;
  hunks: DiffHunk[];
  added: number;
  removed: number;
  binary: boolean;
};

// A pasted patch is untrusted input that shares a payload field with shell commands, so the parser is bounded on both axes.
const MAX_FILES = 400;
const MAX_LINES = 20000;

const HUNK = /^@@+ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@+(.*)$/;

/** Distinguishes a patch from the other thing an approval payload can carry: a command line. */
export function looksLikeDiff(text: string): boolean {
  if (typeof text !== "string" || !text) return false;
  const lines = text.split(/\r?\n/).slice(0, MAX_LINES);
  if (lines.some((line) => HUNK.test(line) || line.startsWith("diff --git ")))
    return true;
  return (
    lines.some((line) => line.startsWith("--- ")) &&
    lines.some((line) => line.startsWith("+++ "))
  );
}

function cleanPath(value: string): string | null {
  // Plain `diff -u` output puts a timestamp after a tab, and git quotes paths that need escaping.
  const path = value
    .split("\t")[0]
    .trim()
    .replace(/^"(.*)"$/, "$1");
  if (!path || path === "/dev/null") return null;
  return path.replace(/^[ab]\//, "");
}

function gitHeaderPaths(rest: string): {
  from: string | null;
  to: string | null;
} {
  // Paths may contain spaces, so the split happens at the ` b/` git always writes rather than at the first blank.
  const marker = rest.lastIndexOf(" b/");
  if (marker > 0)
    return {
      from: cleanPath(rest.slice(0, marker)),
      to: cleanPath(rest.slice(marker + 1)),
    };
  const halves = rest.split(" ");
  if (halves.length === 2)
    return { from: cleanPath(halves[0]), to: cleanPath(halves[1]) };
  return { from: null, to: null };
}

function emptyFile(path: string, oldPath: string | null): DiffFile {
  return { path, oldPath, hunks: [], added: 0, removed: 0, binary: false };
}

function commit(files: DiffFile[], file: DiffFile | null) {
  if (file && (file.hunks.length || file.binary || file.path || file.oldPath))
    files.push(file);
}

/** Returns whatever it could make sense of; a patch that arrives truncated or mangled still renders its readable part. */
export function parseUnifiedDiff(text: string): DiffFile[] {
  const files: DiffFile[] = [];
  // The payload is agent-supplied JSON, so a non-string gets the same treatment as an unparsable patch.
  if (typeof text !== "string" || !text) return files;
  let current: DiffFile | null = null;
  let hunk: DiffHunk | null = null;
  let oldLine = 0;
  let newLine = 0;

  try {
    const lines = text.split(/\r?\n/);
    for (let index = 0; index < lines.length && index < MAX_LINES; index += 1) {
      if (files.length >= MAX_FILES) break;
      const line = lines[index];

      if (line.startsWith("diff --git ")) {
        commit(files, current);
        const { from, to } = gitHeaderPaths(line.slice("diff --git ".length));
        current = emptyFile(
          to || from || "",
          from && from !== to ? from : null,
        );
        hunk = null;
        continue;
      }

      if (line.startsWith("--- ")) {
        if (!current || current.hunks.length || current.binary) {
          commit(files, current);
          current = emptyFile("", null);
        }
        current.oldPath = cleanPath(line.slice(4));
        hunk = null;
        continue;
      }

      if (line.startsWith("+++ ")) {
        const path = cleanPath(line.slice(4));
        if (!current) current = emptyFile(path || "", null);
        else if (path) current.path = path;
        hunk = null;
        continue;
      }

      const bounds = HUNK.exec(line);
      if (bounds) {
        if (!current) current = emptyFile("", null);
        hunk = { header: line, lines: [] };
        current.hunks.push(hunk);
        oldLine = Number(bounds[1]);
        newLine = Number(bounds[3]);
        continue;
      }

      if (
        line.startsWith("Binary files ") ||
        line.startsWith("GIT binary patch")
      ) {
        if (!current) current = emptyFile("", null);
        current.binary = true;
        hunk = null;
        continue;
      }

      if (line.startsWith("rename from ") || line.startsWith("copy from ")) {
        if (!current) current = emptyFile("", null);
        current.oldPath = cleanPath(line.slice(line.indexOf("from ") + 5));
        continue;
      }

      if (line.startsWith("rename to ") || line.startsWith("copy to ")) {
        if (!current) current = emptyFile("", null);
        current.path =
          cleanPath(line.slice(line.indexOf("to ") + 3)) || current.path;
        continue;
      }

      if (line.startsWith("new file mode")) {
        if (current) current.oldPath = null;
        continue;
      }

      if (!hunk) continue;

      if (line.startsWith("\\")) {
        hunk.lines.push({
          kind: "meta",
          text: line,
          oldLine: null,
          newLine: null,
        });
        continue;
      }
      if (line.startsWith("+")) {
        if (current) current.added += 1;
        hunk.lines.push({
          kind: "added",
          text: line.slice(1),
          oldLine: null,
          newLine,
        });
        newLine += 1;
        continue;
      }
      if (line.startsWith("-")) {
        if (current) current.removed += 1;
        hunk.lines.push({
          kind: "removed",
          text: line.slice(1),
          oldLine,
          newLine: null,
        });
        oldLine += 1;
        continue;
      }
      if (line.startsWith(" ") || line === "") {
        hunk.lines.push({
          kind: "context",
          text: line.slice(1),
          oldLine,
          newLine,
        });
        oldLine += 1;
        newLine += 1;
        continue;
      }
      // Anything else ends the hunk: trailing prose after a patch is not part of it.
      hunk = null;
    }
    commit(files, current);
  } catch {
    commit(files, current);
  }
  return files.slice(0, MAX_FILES);
}
