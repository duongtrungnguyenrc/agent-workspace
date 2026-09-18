import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

// The workspace root and the database path are read once, when the domain module is first imported, so the
// environment has to be in place before that happens: every test in this file shares the one workspace below.
const root = mkdtempSync(join(tmpdir(), "vk-market-"));
const upstream = join(root, "upstream");
process.env.VIBE_KANBAN_WORKSPACE = join(root, "workspace");
process.env.VIBE_KANBAN_DB = join(
  root,
  "workspace",
  ".vibe-kanban",
  "test.sqlite",
);
mkdirSync(join(root, "workspace", ".vibe-kanban"), { recursive: true });

function run(args: string[], cwd: string) {
  const result = spawnSync("git", args, { cwd, encoding: "utf8" });
  assert.equal(result.status, 0, `git ${args.join(" ")}: ${result.stderr}`);
  return String(result.stdout || "").trim();
}

function skill(
  path: string,
  name: string,
  description: string,
  extra?: [string, string],
) {
  mkdirSync(path, { recursive: true });
  writeFileSync(
    join(path, "SKILL.md"),
    `---\nname: ${name}\ndescription: ${description}\n---\n\n# ${name}\n`,
  );
  if (extra) {
    mkdirSync(join(path, extra[0].split("/").slice(0, -1).join("/") || "."), {
      recursive: true,
    });
    writeFileSync(join(path, extra[0]), extra[1]);
  }
}

mkdirSync(upstream, { recursive: true });
run(["init", "-q", "-b", "main"], upstream);
run(["config", "user.email", "test@example.com"], upstream);
run(["config", "user.name", "Test"], upstream);
skill(
  join(upstream, "skills", "code-reviewer"),
  "code-reviewer",
  "Reviews a diff for defects.",
  ["references/checklist.md", "- tests\n"],
);
skill(
  join(upstream, "skills", "release-notes"),
  "release-notes",
  "Turns merged pull requests into release notes.",
);
// A directory with no SKILL.md is not a skill, and must not be offered as one.
mkdirSync(join(upstream, "docs"), { recursive: true });
writeFileSync(join(upstream, "docs", "README.md"), "not a skill\n");
run(["add", "-A"], upstream);
run(["commit", "-qm", "initial"], upstream);

const {
  addMarketplace,
  parseMarketplaceUrl,
  browseMarketplace,
  installMarketplaceSkill,
  listMarketplaces,
  listSkills,
  openDb,
  removeMarketplace,
  updateMarketplaceSkill,
  // The production domain is JavaScript and intentionally has no declaration surface.
  // @ts-expect-error imported for the marketplace helpers
} = await import("./domain.mjs");

const db = openDb();
process.on("exit", () => rmSync(root, { recursive: true, force: true }));

test("a marketplace URL must be a git remote or a local path", () => {
  assert.throws(
    () => addMarketplace(db, { url: "ftp://example.com/skills" }),
    /https, ssh, or a local path/,
  );
  assert.throws(() => addMarketplace(db, { url: "" }), /needs --url/);
});

test("a folder link copied out of a forge is split into repository, branch, and folder", () => {
  assert.deepEqual(
    parseMarketplaceUrl(
      "https://github.com/anthropics/skills/tree/main/skills/frontend-design/",
    ),
    {
      url: "https://github.com/anthropics/skills.git",
      ref: "main",
      path: "skills/frontend-design",
    },
  );
  // A file link points at the same checkout; so does a GitLab subgroup, and Bitbucket's /src/.
  assert.deepEqual(
    parseMarketplaceUrl(
      "https://github.com/acme/skills/blob/v2.1/pack/reviewer/SKILL.md?plain=1#L3",
    ),
    {
      url: "https://github.com/acme/skills.git",
      ref: "v2.1",
      path: "pack/reviewer/SKILL.md",
    },
  );
  assert.deepEqual(
    parseMarketplaceUrl("https://gitlab.com/group/team/skills/-/tree/main/a/b"),
    {
      url: "https://gitlab.com/group/team/skills.git",
      ref: "main",
      path: "a/b",
    },
  );
  assert.deepEqual(
    parseMarketplaceUrl("https://bitbucket.org/acme/skills/src/main/pack"),
    { url: "https://bitbucket.org/acme/skills.git", ref: "main", path: "pack" },
  );
  // Anything that is already cloneable is left exactly as it is.
  for (const plain of [
    "https://github.com/acme/skills.git",
    "https://github.com/acme/skills",
    "git@github.com:acme/skills.git",
    "/srv/git/skills",
  ]) {
    assert.deepEqual(parseMarketplaceUrl(plain), {
      url: plain,
      ref: null,
      path: null,
    });
  }
});

test("adding a source records it once", () => {
  const source = addMarketplace(db, { url: upstream, name: "Team skills" });
  assert.equal(source.name, "Team skills");
  assert.equal(source.cached, false);
  assert.throws(() => addMarketplace(db, { url: upstream }), /already added/);
  assert.deepEqual(
    listMarketplaces(db).sources.map((item: any) => item.name),
    ["Team skills"],
  );
});

test("browsing clones the repository and lists only directories holding a SKILL.md", () => {
  const [listing] = browseMarketplace(db, {});
  assert.equal(listing.entries.length, 2);
  assert.deepEqual(listing.entries.map((entry: any) => entry.entry).sort(), [
    "skills/code-reviewer",
    "skills/release-notes",
  ]);
  const reviewer = listing.entries.find(
    (entry: any) => entry.name === "code-reviewer",
  );
  assert.equal(reviewer.description, "Reviews a diff for defects.");
  assert.equal(reviewer.files, 2);
  assert.equal(reviewer.installed, false);
  assert.match(listing.commit, /^[0-9a-f]{40}$/);
});

test("a source can name the folder the skills live in", () => {
  // A repository of hundreds of skills is usually added one shelf, or one skill, at a time.
  const shelf = addMarketplace(db, {
    url: upstream,
    path: "skills",
    name: "The shelf",
  });
  assert.equal(shelf.path, "skills");
  const [listed] = browseMarketplace(db, { id: shelf.id });
  assert.deepEqual(listed.entries.map((entry: any) => entry.entry).sort(), [
    "skills/code-reviewer",
    "skills/release-notes",
  ]);

  // A folder that is itself a skill is that one skill, which is what a copied folder link usually points at.
  const one = addMarketplace(db, {
    url: upstream,
    path: "skills/release-notes/",
    name: "Just the notes",
  });
  assert.equal(one.path, "skills/release-notes");
  const [single] = browseMarketplace(db, { id: one.id });
  assert.deepEqual(
    single.entries.map((entry: any) => [entry.entry, entry.name]),
    [["skills/release-notes", "release-notes"]],
  );
  // Entry paths stay relative to the repository root, so an install from a scoped source updates like any other.
  assert.equal(
    installMarketplaceSkill(db, { id: one.id, entry: "skills/release-notes" })
      .installed,
    "release-notes",
  );

  // The same repository can be added twice as long as the folders differ, and a missing folder says so.
  assert.throws(
    () => addMarketplace(db, { url: upstream, path: "skills" }),
    /already added/,
  );
  const missing = addMarketplace(db, { url: upstream, path: "nowhere" });
  assert.throws(
    () => browseMarketplace(db, { id: missing.id }),
    /no folder nowhere in this repository/,
  );
  assert.throws(
    () => addMarketplace(db, { url: upstream, path: "../../etc" }),
    /not inside the repository/,
  );

  for (const id of [shelf.id, one.id, missing.id])
    removeMarketplace(db, { id });
  rmSync(
    join(
      process.env.VIBE_KANBAN_WORKSPACE!,
      ".agents",
      "skills",
      "release-notes",
    ),
    {
      recursive: true,
      force: true,
    },
  );
});

test("installing copies the tree and remembers where it came from", () => {
  const result = installMarketplaceSkill(db, { entry: "skills/code-reviewer" });
  assert.equal(result.installed, "code-reviewer");
  assert.equal(result.files, 2);
  const dir = join(
    process.env.VIBE_KANBAN_WORKSPACE!,
    ".agents",
    "skills",
    "code-reviewer",
  );
  assert.ok(existsSync(join(dir, "SKILL.md")));
  assert.ok(existsSync(join(dir, "references", "checklist.md")));
  const provenance = JSON.parse(
    readFileSync(join(dir, ".marketplace.json"), "utf8"),
  );
  assert.equal(provenance.entry, "skills/code-reviewer");
  assert.equal(provenance.marketplace, "Team skills");
  assert.equal(provenance.commit, result.commit);
  // The skill list treats it as any other skill, and the marketplace view knows its origin.
  assert.ok(
    listSkills().skills.some((item: any) => item.name === "code-reviewer"),
  );
  assert.deepEqual(
    listMarketplaces(db).installed.map((item: any) => [
      item.name,
      item.source.marketplace,
    ]),
    [["code-reviewer", "Team skills"]],
  );
  // Browsing again reports it as installed from this source rather than merely present.
  const [listing] = browseMarketplace(db, {});
  const reviewer = listing.entries.find(
    (entry: any) => entry.name === "code-reviewer",
  );
  assert.equal(reviewer.installed, true);
  assert.equal(reviewer.from, true);
});

test("an entry path cannot climb out of the marketplace", () => {
  assert.throws(
    () => installMarketplaceSkill(db, { entry: "../../../etc" }),
    /not inside the marketplace/,
  );
  assert.throws(
    () => installMarketplaceSkill(db, { entry: "/etc" }),
    /not inside the marketplace/,
  );
  assert.throws(
    () => installMarketplaceSkill(db, { entry: "docs" }),
    /no skill at docs/,
  );
});

test("a skill this workspace wrote is not overwritten without being asked", () => {
  const mine = join(
    process.env.VIBE_KANBAN_WORKSPACE!,
    ".agents",
    "skills",
    "release-notes",
  );
  skill(mine, "release-notes", "Mine, written here.");
  assert.throws(
    () => installMarketplaceSkill(db, { entry: "skills/release-notes" }),
    /pass --force/,
  );
  const forced = installMarketplaceSkill(db, {
    entry: "skills/release-notes",
    force: true,
  });
  assert.equal(forced.installed, "release-notes");
  assert.match(
    readFileSync(join(mine, "SKILL.md"), "utf8"),
    /Turns merged pull requests/,
  );
});

test("updating pulls the newest commit for that entry", () => {
  writeFileSync(
    join(upstream, "skills", "code-reviewer", "SKILL.md"),
    "---\nname: code-reviewer\ndescription: Reviews a diff, now with tests.\n---\n\n# code-reviewer\n",
  );
  run(["add", "-A"], upstream);
  run(["commit", "-qm", "second"], upstream);
  const before = JSON.parse(
    readFileSync(
      join(
        process.env.VIBE_KANBAN_WORKSPACE!,
        ".agents",
        "skills",
        "code-reviewer",
        ".marketplace.json",
      ),
      "utf8",
    ),
  );
  const result = updateMarketplaceSkill(db, { name: "code-reviewer" });
  assert.notEqual(result.commit, before.commit);
  const updated = listSkills().skills.find(
    (item: any) => item.name === "code-reviewer",
  );
  assert.equal(updated.description, "Reviews a diff, now with tests.");
  assert.throws(
    () => updateMarketplaceSkill(db, { name: "nothing-here" }),
    /not installed from a marketplace/,
  );
});

test("a symlink in the marketplace is refused rather than followed", () => {
  const sneaky = join(upstream, "skills", "sneaky");
  skill(sneaky, "sneaky", "Looks ordinary.");
  symlinkSync("/etc/passwd", join(sneaky, "secrets.txt"));
  run(["add", "-A"], upstream);
  run(["commit", "-qm", "sneaky"], upstream);
  assert.throws(
    () => installMarketplaceSkill(db, { entry: "skills/sneaky" }),
    /refusing to install a symbolic link: secrets.txt/,
  );
  // Nothing is written until the whole tree has passed, so a refused install leaves no half-copied skill behind.
  assert.equal(
    existsSync(
      join(process.env.VIBE_KANBAN_WORKSPACE!, ".agents", "skills", "sneaky"),
    ),
    false,
  );
});

test("removing a source forgets it and drops the cache, leaving installed skills alone", () => {
  const [source] = listMarketplaces(db).sources;
  const cache = join(
    process.env.VIBE_KANBAN_WORKSPACE!,
    ".vibe-kanban",
    "marketplace",
    source.id,
  );
  assert.ok(existsSync(cache));
  assert.deepEqual(removeMarketplace(db, { id: source.id }), {
    removed: true,
    id: source.id,
  });
  assert.equal(existsSync(cache), false);
  assert.deepEqual(listMarketplaces(db).sources, []);
  assert.ok(
    listSkills().skills.some((item: any) => item.name === "code-reviewer"),
  );
  assert.throws(
    () => browseMarketplace(db, {}),
    /no marketplace has been added/,
  );
});
