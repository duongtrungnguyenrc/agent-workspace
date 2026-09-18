import assert from "node:assert/strict";
import test from "node:test";
import { looksLikeDiff, parseUnifiedDiff } from "./diff-view-model.ts";

const patch = [
  "diff --git a/ui/src/app.tsx b/ui/src/app.tsx",
  "index 1111111..2222222 100644",
  "--- a/ui/src/app.tsx",
  "+++ b/ui/src/app.tsx",
  "@@ -12,4 +12,5 @@ export function App() {",
  "   const [open, setOpen] = useState(false);",
  "-  return <Old />;",
  "+  return <New />;",
  "+  // unreachable",
  "   }",
  "diff --git a/server/notes.md b/server/notes.md",
  "new file mode 100644",
  "--- /dev/null",
  "+++ b/server/notes.md",
  "@@ -0,0 +1,2 @@",
  "+# Notes",
  "+Second line",
  "\\ No newline at end of file",
].join("\n");

test("a two-file git patch keeps its counts and numbers each line from the hunk header", () => {
  const files = parseUnifiedDiff(patch);
  assert.equal(files.length, 2);
  assert.deepEqual(
    files.map((file) => file.path),
    ["ui/src/app.tsx", "server/notes.md"],
  );
  assert.deepEqual([files[0].added, files[0].removed], [2, 1]);
  assert.deepEqual([files[1].added, files[1].removed], [2, 0]);

  const lines = files[0].hunks[0].lines;
  assert.deepEqual(
    lines.map((line) => line.kind),
    ["context", "removed", "added", "added", "context"],
  );
  assert.deepEqual(
    lines.map((line) => [line.oldLine, line.newLine]),
    [
      [12, 12],
      [13, null],
      [null, 13],
      [null, 14],
      [14, 15],
    ],
  );
  assert.equal(lines[2].text, "  return <New />;");
  assert.equal(
    files[0].hunks[0].header,
    "@@ -12,4 +12,5 @@ export function App() {",
  );

  // A new file has no previous path, so the header has nothing to point away from.
  assert.equal(files[1].oldPath, null);
  assert.equal(files[1].hunks[0].lines.at(-1)?.kind, "meta");
});

test("a rename carries both paths", () => {
  const files = parseUnifiedDiff(
    [
      "diff --git a/ui/old-name.ts b/ui/new-name.ts",
      "similarity index 96%",
      "rename from ui/old-name.ts",
      "rename to ui/new-name.ts",
      "--- a/ui/old-name.ts",
      "+++ b/ui/new-name.ts",
      "@@ -1,2 +1,2 @@",
      '-const name = "old";',
      '+const name = "new";',
      " export { name };",
    ].join("\n"),
  );
  assert.equal(files.length, 1);
  assert.equal(files[0].oldPath, "ui/old-name.ts");
  assert.equal(files[0].path, "ui/new-name.ts");
  assert.deepEqual([files[0].added, files[0].removed], [1, 1]);
});

test("a binary file is flagged rather than rendered", () => {
  const files = parseUnifiedDiff(
    [
      "diff --git a/ui/logo.png b/ui/logo.png",
      "index 3333333..4444444 100644",
      "Binary files a/ui/logo.png and b/ui/logo.png differ",
    ].join("\n"),
  );
  assert.equal(files.length, 1);
  assert.equal(files[0].binary, true);
  assert.equal(files[0].path, "ui/logo.png");
  assert.deepEqual(files[0].hunks, []);
});

test("markers without a git header still yield one file, and a bare hunk yields a nameless one", () => {
  const plain = parseUnifiedDiff(
    ["--- a/notes.txt", "+++ b/notes.txt", "@@ -1 +1 @@", "-one", "+two"].join(
      "\n",
    ),
  );
  assert.equal(plain.length, 1);
  assert.equal(plain[0].path, "notes.txt");

  const bare = parseUnifiedDiff(
    ["@@ -5,2 +5,2 @@", "-gone", "+kept"].join("\n"),
  );
  assert.equal(bare.length, 1);
  assert.equal(bare[0].path, "");
  assert.equal(bare[0].oldPath, null);
  assert.deepEqual(
    bare[0].hunks[0].lines.map((line) => [line.oldLine, line.newLine]),
    [
      [5, null],
      [null, 5],
    ],
  );
});

test("a command is not mistaken for a patch", () => {
  assert.equal(looksLikeDiff("pnpm test -- report"), false);
  assert.equal(looksLikeDiff("git commit -m 'add --- and +++'"), false);
  assert.equal(looksLikeDiff(""), false);
  assert.equal(looksLikeDiff(patch), true);
  assert.equal(looksLikeDiff("@@ -1 +1 @@\n-a\n+b"), true);
  assert.equal(looksLikeDiff("--- a/x\n+++ b/x\n"), true);
});

test("malformed input returns what it can instead of throwing", () => {
  assert.deepEqual(parseUnifiedDiff(""), []);
  assert.deepEqual(parseUnifiedDiff("just a sentence about a diff"), []);
  assert.deepEqual(parseUnifiedDiff(undefined as unknown as string), []);
  assert.deepEqual(parseUnifiedDiff("@@ -x,y +z @@\n+orphan"), []);

  const truncated = parseUnifiedDiff(
    "diff --git a/a.ts b/a.ts\n@@ -1,9 +1,9 @@\n+added\n",
  );
  assert.equal(truncated.length, 1);
  assert.equal(truncated[0].added, 1);
});

test("the parser stops rather than walking a runaway payload", () => {
  const huge = Array.from(
    { length: 500 },
    (_, index) =>
      `diff --git a/f${index}.ts b/f${index}.ts\n@@ -1 +1 @@\n+line`,
  ).join("\n");
  assert.equal(parseUnifiedDiff(huge).length, 400);
});
