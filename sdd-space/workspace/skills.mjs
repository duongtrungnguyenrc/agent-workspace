import { workspaceDirectory } from "./storage.ts";
import {
  copyFileSync,
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { dirname, extname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fail } from "../cli/errors.mjs";
import {
  parseWorkflowDocument,
  SKILL_NAME_PATTERN,
  parseFrontmatter,
  shortHash,
  validateWorkflowName,
  yamlScalar,
} from "../cli/workflow-document.mjs";
import { skillsDir, skillTemplateDir, workspaceRoot, toPosix, walkFiles } from "./paths.mjs";
import { DEFAULT_WORKFLOW_NAME, workflowFiles } from "./workflows.mjs";
import { capabilityNames, resolveSkillCapability } from "./skill-capabilities.mjs";
import { recordWorkspaceRevision, setting, setSetting } from "./settings.mjs";

import { now } from "./command-values.mjs";
const SKILL_LINK_TARGETS = {
  claude: join(workspaceRoot, ".claude", "skills"),
  codex: join(workspaceRoot, ".codex", "skills"),
};
const SKILL_TEXT_EXTENSIONS = new Set([
  ".md",
  ".markdown",
  ".yaml",
  ".yml",
  ".json",
  ".txt",
  ".sh",
  ".mjs",
  ".cjs",
  ".js",
  ".ts",
]);
const SKILL_FILE_LIMIT = 256 * 1024;
// What the workflows say about skills: which workflow names a skill may point at, and which skills the stages depend
// on. A skill a stage names is load-bearing for the flow, which is what makes it "core" rather than an optional plugin.
function workflowSkillIndex() {
  const workflows = new Set();
  const required = new Set();
  for (const file of workflowFiles()) {
    workflows.add(file.name);
    try {
      const text = readFileSync(file.full, "utf8");
      for (const node of parseWorkflowDocument(text, file.name).nodes) {
        for (const skill of node.skills) required.add(skill);
      }
      // A stage that links to a skill's file depends on it just as much as one that names it.
      for (const match of text.matchAll(/\.\.\/skills\/([a-z0-9-]+)\//g)) required.add(match[1]);
    } catch (error) {
      console.error(`[sdd-space] cannot read ${toPosix(relative(workspaceRoot, file.full))}: ${error.message}`);
    }
  }
  if (!workflows.size) workflows.add(DEFAULT_WORKFLOW_NAME);
  return { workflows, required };
}

function validateSkillName(name) {
  const value = String(name || "").trim();
  if (!SKILL_NAME_PATTERN.test(value))
    fail(`invalid skill name: ${name || "(empty)"}. Use lowercase letters, digits, and dashes`);
  return value;
}

function skillDir(name) {
  return join(skillsDir, validateSkillName(name));
}

function skillLinks(name) {
  const links = {};
  for (const [agent, target] of Object.entries(SKILL_LINK_TARGETS)) {
    try {
      const stat = lstatSync(join(target, name));
      links[agent] = stat.isSymbolicLink() || stat.isDirectory();
    } catch {
      links[agent] = false;
    }
  }
  return links;
}

function readSkill(name, index = null) {
  const dir = skillDir(name);
  const skillFile = join(dir, "SKILL.md");
  if (!existsSync(skillFile)) fail(`skill not found: ${name}`);
  const files = walkFiles(dir);
  const text = readFileSync(skillFile, "utf8");
  const { data, present } = parseFrontmatter(text);
  const warnings = [];
  if (!present)
    warnings.push("SKILL.md has no frontmatter; agents need `name` and `description` to consider this skill");
  if (present && !data.name) warnings.push("frontmatter is missing `name`");
  if (present && !data.description) warnings.push("frontmatter is missing `description`");
  if (data.name && data.name !== name)
    warnings.push(`frontmatter name "${data.name}" differs from the directory name "${name}"`);
  const workflow = typeof data.workflow === "string" && data.workflow.trim() ? data.workflow.trim() : null;
  const capabilities = capabilityNames(data.metadata?.capabilities);
  const sourceTypes = capabilityNames(data.metadata?.["source-types"]);
  for (const name of [...capabilities, ...sourceTypes]) {
    if (!SKILL_NAME_PATTERN.test(name)) warnings.push(`invalid capability or source type: ${name}`);
  }
  if (workflow && index && !index.workflows.has(workflow)) {
    warnings.push(`names the workflow "${workflow}", which does not exist; pick another one or clear it`);
  }
  const hash = createHash("sha1");
  for (const file of files) {
    hash.update(`${file.path}\n`);
    if (file.size <= SKILL_FILE_LIMIT * 4) hash.update(readFileSync(file.full));
    else hash.update(`${file.size}:${Math.round(file.mtime)}`);
  }
  return {
    name,
    path: toPosix(relative(workspaceRoot, dir)),
    title: (text.match(/^#\s+(.+)$/m) || [])[1]?.trim() || (typeof data.name === "string" ? data.name : name),
    description: typeof data.description === "string" ? data.description : "",
    // The workflow this skill executes. Agents read it from the frontmatter; the UI sets it from the skill page.
    workflow,
    metadata: data.metadata && typeof data.metadata === "object" ? data.metadata : {},
    capabilities: capabilities.filter((name) => SKILL_NAME_PATTERN.test(name)),
    source_types: sourceTypes.filter((name) => SKILL_NAME_PATTERN.test(name)),
    // Part of the flow when it runs a workflow or a stage hands off to it; otherwise an optional connector.
    role: index && (index.required.has(name) || (workflow && index.workflows.has(workflow))) ? "core" : "plugin",
    files: files.map((file) => ({
      path: file.path,
      size: file.size,
      updated_at: new Date(file.mtime).toISOString(),
    })),
    links: skillLinks(name),
    updated_at: new Date(Math.max(...files.map((file) => file.mtime))).toISOString(),
    hash: hash.digest("hex").slice(0, 10),
    warnings,
  };
}

// ---------------------------------------------------------------------------
// Skill marketplace
//
// A marketplace is a git repository holding skills, each a directory with a
// SKILL.md. Installing copies one into .agents/skills and records where it came
// from, so it can be updated later and so nobody has to guess whether a skill is
// local work or someone else's. Nothing is fetched or run without being asked.

const MARKETPLACE_SETTING = "skill_marketplaces";
const MARKETPLACE_FILE = ".marketplace.json";
const MAX_SKILL_FILES = 200;
const MAX_SKILL_BYTES = 2 * 1024 * 1024;

function marketplaceCacheDir(id) {
  return join(workspaceDirectory(workspaceRoot), "marketplace", id);
}

function readMarketplaces(db) {
  try {
    const parsed = JSON.parse(setting(db, MARKETPLACE_SETTING, "[]") || "[]");
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function writeMarketplaces(db, sources) {
  setSetting(db, MARKETPLACE_SETTING, JSON.stringify(sources));
  return sources;
}

function marketplaceId(url, path) {
  return `src-${shortHash(path ? `${url}#${path}` : url)}`;
}

/** Where a forge puts the branch and the folder in a link you can copy out of its file browser. */
const BROWSE_MARKERS = [
  /\/-\/(?:tree|blob)\//, // GitLab, including subgroups
  /\/(?:tree|blob)\//, // GitHub, Gitea, Codeberg
  /\/src\//, // Bitbucket
];

/**
 * Accepts what a person actually has in hand. A skill usually lives in a subfolder of a large repository, and the
 * link you copy from GitHub points at that folder on a branch — it is not something git can clone. So a browse link
 * is split back into the repository to clone, the branch, and the folder inside it.
 */
function parseMarketplaceUrl(raw) {
  const value = String(raw || "").trim();
  if (!value) fail("a marketplace needs --url <git repository or folder link>");
  const clean = value.replace(/[?#].*$/, "").replace(/\/+$/, "");
  if (!/^(https:\/\/|git@|ssh:\/\/|file:\/\/|\/)/.test(clean)) {
    fail("a marketplace URL must be https, ssh, or a local path");
  }
  for (const marker of BROWSE_MARKERS) {
    const found = clean.match(marker);
    if (!found || !clean.startsWith("https://")) continue;
    const repo = clean.slice(0, found.index);
    const rest = clean.slice(found.index + found[0].length).split("/");
    // A branch name may itself contain slashes, and a link cannot say where the branch ends and the folder begins.
    // The first segment is the usual answer; --ref and the branch field are there for when it is not.
    const ref = rest.shift() || null;
    const path = rest.join("/");
    // Only a real repository URL: host plus at least an owner and a name, so a plain path that happens to contain
    // a segment named "src" is left alone.
    const owned = repo.replace(/^https:\/\/[^/]+\/?/, "").split("/");
    if (!ref || owned.length < 2 || owned.some((segment) => !segment)) break;
    return { url: `${repo}.git`, ref, path: path || null };
  }
  return { url: clean, ref: null, path: null };
}

/** A folder inside a checkout, which must stay inside it. */
function marketplacePath(value) {
  const path = toPosix(String(value || "").trim()).replace(/^\/+|\/+$/g, "");
  if (!path) return null;
  if (path.split("/").some((segment) => segment === ".." || segment === "."))
    fail("that folder path is not inside the repository");
  return path;
}

/** Resolves a path inside a checkout, refusing anything that leaves it. */
function insideCheckout(dir, path) {
  const target = resolve(dir, path || ".");
  const step = relative(resolve(dir), target);
  if (step.startsWith("..") || isAbsolute(step)) fail("that entry path is not inside the marketplace");
  return target;
}

function git(args, cwd) {
  const result = spawnSync("git", args, {
    cwd,
    encoding: "utf8",
    timeout: 120_000,
    env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
  });
  if (result.error || result.status !== 0) {
    fail(
      `git ${args[0]} failed: ${String(result.stderr || result.error?.message || "unknown error")
        .trim()
        .slice(0, 300)}`,
    );
  }
  return String(result.stdout || "").trim();
}

/** Brings the source's working copy up to date, cloning it the first time. */
function syncMarketplace(source) {
  const dir = marketplaceCacheDir(source.id);
  if (existsSync(join(dir, ".git"))) {
    git(["fetch", "--depth", "1", "origin", source.ref || "HEAD"], dir);
    git(["reset", "--hard", "FETCH_HEAD"], dir);
  } else {
    mkdirSync(dirname(dir), { recursive: true });
    rmSync(dir, { recursive: true, force: true });
    const args = ["clone", "--depth", "1"];
    if (source.ref) args.push("--branch", source.ref);
    git([...args, source.url, dir]);
  }
  return { dir, commit: gitValueIn(dir, ["rev-parse", "HEAD"]) };
}

function gitValueIn(cwd, args) {
  const result = spawnSync("git", args, {
    cwd,
    encoding: "utf8",
    timeout: 20_000,
  });
  return result.status === 0 ? String(result.stdout || "").trim() : null;
}

/**
 * Every directory that is a skill, wherever it sits. A source that names a folder is searched from there, so a
 * repository of hundreds of skills can be added one folder at a time; entry paths stay relative to the repository
 * root either way, because that is what an install records and later updates from.
 */
function marketplaceEntries(dir, base) {
  const root = insideCheckout(dir, base);
  if (!existsSync(root)) fail(`no folder ${base} in this repository${base ? " on that branch" : ""}`);
  // The folder may be the skill itself rather than a shelf of them, which is what a copied folder link usually is.
  if (existsSync(join(root, "SKILL.md"))) {
    const { data } = parseFrontmatter(readFileSync(join(root, "SKILL.md"), "utf8"));
    return [
      {
        entry: toPosix(relative(dir, root)),
        name: validSkillName(data.name) || root.split(sep).pop(),
        description: String(data.description || "").trim(),
        workflow: data.workflow ? String(data.workflow) : null,
        files: walkFiles(root).length,
      },
    ];
  }
  const entries = [];
  const walk = (current, depth) => {
    if (depth > 4 || entries.length >= 200) return;
    let contents;
    try {
      contents = readdirSync(current, { withFileTypes: true });
    } catch {
      return;
    }
    for (const item of contents) {
      if (!item.isDirectory() || item.name.startsWith(".") || item.name === "node_modules") continue;
      const child = join(current, item.name);
      const skillFile = join(child, "SKILL.md");
      if (existsSync(skillFile)) {
        const { data } = parseFrontmatter(readFileSync(skillFile, "utf8"));
        entries.push({
          entry: toPosix(relative(dir, child)),
          name: validSkillName(data.name) || item.name,
          description: String(data.description || "").trim(),
          workflow: data.workflow ? String(data.workflow) : null,
          files: walkFiles(child).length,
        });
        continue;
      }
      walk(child, depth + 1);
    }
  };
  walk(root, 0);
  return entries.sort((a, b) => a.name.localeCompare(b.name));
}

function validSkillName(value) {
  const name = String(value || "").trim();
  return SKILL_NAME_PATTERN.test(name) ? name : null;
}

/** Copies a skill out of a checkout, refusing anything that does not belong in one. */
function copySkillTree(from, to) {
  const files = walkFiles(from);
  if (!files.length) fail("that entry has no files");
  if (files.length > MAX_SKILL_FILES) fail(`a skill may bring at most ${MAX_SKILL_FILES} files`);
  let total = 0;
  for (const file of files) {
    if (lstatSync(file.full).isSymbolicLink()) fail(`refusing to install a symbolic link: ${file.path}`);
    total += file.size;
    if (total > MAX_SKILL_BYTES) fail("a skill may bring at most 2 MB");
  }
  rmSync(to, { recursive: true, force: true });
  mkdirSync(to, { recursive: true });
  for (const file of files) {
    const target = join(to, file.path);
    mkdirSync(dirname(target), { recursive: true });
    copyFileSync(file.full, target);
  }
  return files.length;
}

function marketplaceProvenance(name) {
  const file = join(skillDir(name), MARKETPLACE_FILE);
  if (!existsSync(file)) return null;
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

function listMarketplaces(db) {
  return {
    sources: readMarketplaces(db).map((source) => ({
      ...source,
      cached: existsSync(join(marketplaceCacheDir(source.id), ".git")),
    })),
    installed: listSkills()
      .skills.map((skill) => ({
        name: skill.name,
        source: marketplaceProvenance(skill.name),
      }))
      .filter((item) => item.source),
  };
}

function addMarketplace(db, args) {
  const parsed = parseMarketplaceUrl(args.url);
  // An explicit --ref or --path always wins over whatever the link happened to say.
  const path = marketplacePath(args.path ?? parsed.path);
  const ref = String(args.ref || parsed.ref || "").trim() || null;
  const sources = readMarketplaces(db);
  const id = marketplaceId(parsed.url, path);
  if (sources.some((source) => source.id === id))
    fail(`marketplace already added: ${parsed.url}${path ? ` (${path})` : ""}`);
  const source = {
    id,
    url: parsed.url,
    name: String(
      args.name ||
        (path ? path.split("/").pop() : "") ||
        parsed.url
          .replace(/\.git$/, "")
          .split("/")
          .pop() ||
        "marketplace",
    ).trim(),
    ref,
    path,
    addedAt: now(),
  };
  writeMarketplaces(db, [...sources, source]);
  return { ...source, cached: false };
}

function removeMarketplace(db, args) {
  const id = String(args.id || args._?.[1] || "").trim();
  const sources = readMarketplaces(db);
  if (!sources.some((source) => source.id === id)) fail(`marketplace not found: ${id}`);
  writeMarketplaces(
    db,
    sources.filter((source) => source.id !== id),
  );
  rmSync(marketplaceCacheDir(id), { recursive: true, force: true });
  return { removed: true, id };
}

/** What a source offers right now. Fetching is explicit, because it touches the network. */
function browseMarketplace(db, args = {}) {
  const sources = readMarketplaces(db);
  if (!sources.length) fail("no marketplace has been added yet: use `marketplace add --url <git repository>`");
  const wanted = args.id ? sources.filter((source) => source.id === String(args.id)) : sources;
  if (!wanted.length) fail(`marketplace not found: ${args.id}`);
  const installed = new Set(listSkills().skills.map((skill) => skill.name));
  return wanted.map((source) => {
    const { dir, commit } = syncMarketplace(source);
    return {
      ...source,
      commit,
      entries: marketplaceEntries(dir, source.path).map((entry) => ({
        ...entry,
        installed: installed.has(entry.name),
        from: marketplaceProvenance(entry.name)?.source === source.id,
      })),
    };
  });
}

function installMarketplaceSkill(db, args) {
  const sources = readMarketplaces(db);
  const source = args.id
    ? sources.find((item) => item.id === String(args.id))
    : sources.length === 1
      ? sources[0]
      : null;
  if (!source)
    fail(args.id ? `marketplace not found: ${args.id}` : "name the marketplace with --id when more than one is added");
  const entry = toPosix(String(args.entry || args._?.[1] || "").trim());
  if (!entry) fail("install requires --entry <path in the marketplace>");
  if (isAbsolute(entry)) fail("that entry path is not inside the marketplace");
  const { dir, commit } = syncMarketplace(source);
  const from = insideCheckout(dir, entry);
  if (!existsSync(join(from, "SKILL.md"))) fail(`no skill at ${entry} in ${source.name}`);
  const { data } = parseFrontmatter(readFileSync(join(from, "SKILL.md"), "utf8"));
  const name = validateSkillName(args.as || validSkillName(data.name) || entry.split("/").pop());
  const target = skillDir(name);
  const provenance = marketplaceProvenance(name);
  if (existsSync(target) && !args.force && !(provenance && provenance.source === source.id)) {
    fail(`a skill named ${name} already exists here; pass --force to replace it`);
  }
  const files = copySkillTree(from, target);
  writeFileSync(
    join(target, MARKETPLACE_FILE),
    `${JSON.stringify({ source: source.id, marketplace: source.name, url: source.url, entry, commit, installedAt: now() }, null, 2)}\n`,
  );
  recordWorkspaceRevision(db, "skills", name, "installed", `from ${source.name} (${entry})`);
  return { installed: name, from: source.name, entry, commit, files };
}

function updateMarketplaceSkill(db, args) {
  const name = validateSkillName(args.name || args._?.[1]);
  const provenance = marketplaceProvenance(name);
  if (!provenance) fail(`${name} was not installed from a marketplace`);
  return installMarketplaceSkill(db, {
    id: provenance.source,
    entry: provenance.entry,
    as: name,
    force: true,
  });
}

function listSkills(options = {}) {
  const skills = [];
  const index = workflowSkillIndex();
  if (existsSync(skillsDir)) {
    for (const entry of readdirSync(skillsDir).sort()) {
      if (!SKILL_NAME_PATTERN.test(entry) || !existsSync(join(skillsDir, entry, "SKILL.md"))) continue;
      skills.push(readSkill(entry, index));
    }
  }
  if (options.capability) return resolveSkillCapability(skills, workspaceRoot, options);
  const snapshot = Object.fromEntries(skills.map((skill) => [skill.name, skill.hash]));
  return {
    root: toPosix(relative(workspaceRoot, skillsDir)),
    targets: Object.fromEntries(
      Object.entries(SKILL_LINK_TARGETS).map(([agent, target]) => [agent, existsSync(dirname(target))]),
    ),
    template: existsSync(join(skillTemplateDir, "SKILL.md")),
    fingerprint: shortHash(JSON.stringify(snapshot)),
    snapshot,
    skills,
  };
}

function getSkill(name) {
  const skill = readSkill(name, workflowSkillIndex());
  const dir = skillDir(name);
  const documents = skill.files
    .filter((file) => SKILL_TEXT_EXTENSIONS.has(extname(file.path)) && file.size <= SKILL_FILE_LIMIT)
    .map((file) => ({
      path: file.path,
      content: readFileSync(join(dir, file.path), "utf8"),
    }));
  return {
    ...skill,
    content: documents.find((doc) => doc.path === "SKILL.md")?.content || "",
    documents,
    targets: Object.fromEntries(
      Object.entries(SKILL_LINK_TARGETS).map(([agent, target]) => [agent, existsSync(dirname(target))]),
    ),
  };
}

function resolveSkillFile(name, relPath) {
  const dir = skillDir(name);
  const cleaned = String(relPath || "")
    .replace(/\\/g, "/")
    .replace(/^\/+/, "");
  if (!cleaned || cleaned.split("/").some((part) => part === "" || part === "." || part === ".."))
    fail(`invalid skill file path: ${relPath || "(empty)"}`);
  if (!SKILL_TEXT_EXTENSIONS.has(extname(cleaned))) fail(`only text files can be edited here: ${cleaned}`);
  const full = resolve(dir, cleaned);
  if (!full.startsWith(dir + sep)) fail(`file is outside the skill directory: ${relPath}`);
  return { full, path: cleaned };
}

function saveSkillFile(name, relPath, content) {
  readSkill(name);
  const target = resolveSkillFile(name, relPath || "SKILL.md");
  if (typeof content !== "string") fail("content must be a string");
  if (Buffer.byteLength(content) > SKILL_FILE_LIMIT) fail(`file is larger than ${SKILL_FILE_LIMIT / 1024} KB`);
  if (target.path === "SKILL.md") {
    const { data, present } = parseFrontmatter(content);
    if (!present || !data.name || !data.description)
      fail("SKILL.md must start with frontmatter that sets `name` and `description`");
  }
  mkdirSync(dirname(target.full), { recursive: true });
  writeFileSync(target.full, content);
  return getSkill(name);
}

function deleteSkillFile(name, relPath) {
  readSkill(name);
  const target = resolveSkillFile(name, relPath);
  if (target.path === "SKILL.md") fail("SKILL.md cannot be removed; delete the whole skill instead");
  if (!existsSync(target.full)) fail(`file not found: ${target.path}`);
  rmSync(target.full);
  return getSkill(name);
}

// Rewrites only the `workflow:` line of SKILL.md so the rest of the frontmatter and the body stay byte-identical.
function setSkillWorkflow(name, workflow) {
  readSkill(name);
  const wanted =
    workflow === null || workflow === undefined || String(workflow).trim() === ""
      ? null
      : validateWorkflowName(workflow);
  if (wanted) loadWorkflow(wanted);
  const path = join(skillDir(name), "SKILL.md");
  const text = readFileSync(path, "utf8");
  const match = text.match(/^(---\r?\n)([\s\S]*?)(\r?\n---(?:\r?\n|$))/);
  if (!match) fail("SKILL.md has no frontmatter to write the workflow into");
  const lines = match[2].split(/\r?\n/).filter((line) => !/^workflow:\s*/.test(line));
  if (wanted) lines.push(`workflow: ${yamlScalar(wanted)}`);
  writeFileSync(path, `${match[1]}${lines.join("\n")}${match[3]}${text.slice(match[0].length)}`);
  return getSkill(name);
}

function linkSkill(name, targets) {
  readSkill(name);
  for (const [agent, wanted] of Object.entries(targets || {})) {
    const target = SKILL_LINK_TARGETS[agent];
    if (!target) fail(`unknown agent: ${agent}. Expected one of: ${Object.keys(SKILL_LINK_TARGETS).join(", ")}`);
    if (typeof wanted !== "boolean") continue;
    const linkPath = join(target, name);
    let current = null;
    try {
      current = lstatSync(linkPath);
    } catch {
      current = null;
    }
    if (wanted) {
      if (current) continue;
      mkdirSync(target, { recursive: true });
      symlinkSync(join("..", "..", ".agents", "skills", name), linkPath, "dir");
    } else if (current) {
      if (!current.isSymbolicLink())
        fail(`${toPosix(relative(workspaceRoot, linkPath))} is not a symlink; remove it manually`);
      unlinkSync(linkPath);
    }
  }
  return getSkill(name);
}

function createSkill(args) {
  const name = validateSkillName(args.name);
  const description = String(args.description || "").trim();
  if (!description) fail("a skill needs a one-sentence description; agents use it to judge when the skill fits");
  const dir = skillDir(name);
  if (existsSync(dir)) fail(`skill already exists: ${name}`);
  const title =
    String(args.title || "").trim() ||
    name
      .split("-")
      .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
      .join(" ");
  mkdirSync(dir, { recursive: true });
  if (existsSync(join(skillTemplateDir, "SKILL.md"))) cpSync(skillTemplateDir, dir, { recursive: true });
  const skillFile = join(dir, "SKILL.md");
  const existing = existsSync(skillFile)
    ? readFileSync(skillFile, "utf8")
    : `---
name: my-plugin
description: placeholder
---

# My Plugin

## Overview

Describe the skill's purpose and expected result.

## When to Use

Describe the tasks and conditions that call for this skill.

## How to Use

Describe the workflow, inputs, and relevant tools or references.

## How to Verify

Describe the checks and evidence that confirm success.

## Do and Don’t

Describe the decisions and constraints that matter for this skill.
`;
  const body = parseFrontmatter(existing)
    .body.replace(/^#\s+.+$/m, `# ${title}`)
    .replace(/^\n+/, "");
  writeFileSync(skillFile, `---\nname: ${name}\ndescription: ${yamlScalar(description)}\n---\n\n${body}`);
  const openai = join(dir, "agents", "openai.yaml");
  if (existsSync(openai)) {
    const short = description.length > 80 ? `${description.slice(0, 77)}...` : description;
    writeFileSync(
      openai,
      `interface:\n  display_name: ${yamlScalar(title)}\n  short_description: ${yamlScalar(short)}\n`,
    );
  }
  // Link into every agent folder that setup already created so the new skill is discoverable without rerunning setup.
  linkSkill(
    name,
    Object.fromEntries(
      Object.entries(SKILL_LINK_TARGETS).map(([agent, target]) => [agent, existsSync(dirname(target))]),
    ),
  );
  return getSkill(name);
}

function deleteSkill(name, args = {}) {
  // The index is what tells a flow skill from a standalone one, so the guard below needs it.
  const skill = readSkill(name, workflowSkillIndex());
  if (skill.role === "core" && !args.force)
    fail(
      `${name} is part of the workspace flow: it runs a workflow, a stage hands off to it, or a workflow links into it. Detach it from the workflows first, or pass force to delete it anyway`,
    );
  linkSkill(name, Object.fromEntries(Object.keys(SKILL_LINK_TARGETS).map((agent) => [agent, false])));
  rmSync(skillDir(name), { recursive: true, force: true });
  return { deleted: true, name };
}

export {
  readSkill,
  listSkills,
  getSkill,
  saveSkillFile,
  deleteSkillFile,
  setSkillWorkflow,
  linkSkill,
  createSkill,
  deleteSkill,
  parseMarketplaceUrl,
  marketplaceProvenance,
  listMarketplaces,
  addMarketplace,
  removeMarketplace,
  browseMarketplace,
  installMarketplaceSkill,
  updateMarketplaceSkill,
};
