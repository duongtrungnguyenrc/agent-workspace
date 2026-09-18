import assert from "node:assert/strict";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  listWorkspaceFiles,
  saveWorkspaceAttachment,
} from "./workspace-files.ts";

function workspace() {
  const root = mkdtempSync(join(tmpdir(), "vk-files-"));
  mkdirSync(join(root, "ui", "components"), { recursive: true });
  mkdirSync(join(root, "node_modules", "left-pad"), { recursive: true });
  writeFileSync(join(root, "README.md"), "# readme");
  writeFileSync(
    join(root, "ui", "toolbar.tsx"),
    "export const Toolbar = () => null;",
  );
  writeFileSync(
    join(root, "ui", "components", "toolbar-item.tsx"),
    "export const Item = () => null;",
  );
  writeFileSync(
    join(root, "node_modules", "left-pad", "index.js"),
    "module.exports = 1;",
  );
  return {
    root,
    cleanup: () => rmSync(root, { recursive: true, force: true }),
  };
}

test("a file search ranks the exact name first and never offers dependency noise", () => {
  const { root, cleanup } = workspace();
  try {
    assert.equal(listWorkspaceFiles(root, "toolbar.tsx")[0], "ui/toolbar.tsx");
    // A prefix matches both, and the shorter path wins the tie.
    assert.deepEqual(listWorkspaceFiles(root, "toolbar"), [
      "ui/toolbar.tsx",
      "ui/components/toolbar-item.tsx",
    ]);
    assert.deepEqual(listWorkspaceFiles(root, "ui/comp"), [
      "ui/components/toolbar-item.tsx",
    ]);
    assert.equal(
      listWorkspaceFiles(root, "").some((path) =>
        path.includes("node_modules"),
      ),
      false,
    );
    assert.deepEqual(listWorkspaceFiles(root, "nothing-matches-this"), []);
    assert.ok(listWorkspaceFiles(root, "", 2).length <= 2);
  } finally {
    cleanup();
  }
});

test("an attachment lands inside the workspace, where a sandboxed agent can still read it", () => {
  const { root, cleanup } = workspace();
  try {
    const png = Buffer.from("89504e470d0a1a0a", "hex").toString("base64");
    const saved = saveWorkspaceAttachment(root, {
      contentType: "image/png",
      data: `data:image/png;base64,${png}`,
      name: "screenshot.png",
    });
    assert.match(saved.path, /^\.vibe-kanban\/attachments\/[0-9a-f-]+\.png$/);
    assert.equal(existsSync(join(root, saved.path)), true);
    assert.equal(readFileSync(join(root, saved.path)).toString("base64"), png);
    assert.equal(saved.name, "screenshot.png");

    assert.throws(
      () =>
        saveWorkspaceAttachment(root, {
          contentType: "application/zip",
          data: png,
        }),
      /unsupported attachment type/,
    );
    assert.throws(
      () =>
        saveWorkspaceAttachment(root, { contentType: "image/png", data: "" }),
      /empty/,
    );
    const huge = Buffer.alloc(9 * 1024 * 1024).toString("base64");
    assert.throws(
      () =>
        saveWorkspaceAttachment(root, { contentType: "image/png", data: huge }),
      /8 MB/,
    );
  } finally {
    cleanup();
  }
});
