import {
  copyFileSync,
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import {
  dirname,
  extname,
  isAbsolute,
  join,
  relative,
  resolve,
  sep,
} from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync, spawnSync } from "node:child_process";
import { DatabaseSync } from "node:sqlite";
import { startServer } from "../server/index.ts";
import { fail } from "./errors.mjs";

const STATUSES = [
  "open",
  "in_progress",
  "in_review",
  "closed",
  "hold",
  "cancelled",
];
const TICKET_TYPES = ["group", "feature", "task"];
const KINDS = ["feature", "bugfix", "refactor", "chore", "docs", "test"];
const STEP_STATUSES = ["pending", "in_progress", "completed", "blocked"];
// Open questions are classified so they can be routed to the right people. Each category has an audience and content rules
// that the `questions` command enforces: product-facing categories must not carry code evidence, technical ones should.
const QUESTION_CATEGORIES = {
  requirement: {
    label: "Requirement",
    audience: "BA / Product Owner",
    code: "forbidden",
    about:
      "business behavior, scope, acceptance criteria, priority, business rules",
  },
  design: {
    label: "Design",
    audience: "Designer / UX",
    code: "forbidden",
    about: "flows, layout, states, copy, interaction, visual direction",
  },
  technical: {
    label: "Technical",
    audience: "Tech Lead / Developers",
    code: "required",
    about:
      "architecture, data contracts, integrations, migrations, code-level tradeoffs",
  },
  operations: {
    label: "Operations",
    audience: "DevOps / Admin / PM",
    code: "allowed",
    about: "environments, access, credentials ownership, releases, deadlines",
  },
};
const KIND_SIGNALS = {
  bugfix: [
    ["fix", 2],
    ["fixes", 2],
    ["fixed", 2],
    ["bug", 2],
    ["hotfix", 2],
    ["broken", 2],
    ["crash", 2],
    ["crashes", 2],
    ["regression", 2],
    ["defect", 2],
    ["not working", 2],
    ["does not work", 2],
    ["doesn't work", 2],
    ["error", 1],
    ["fail", 1],
    ["fails", 1],
    ["failing", 1],
    ["incorrect", 1],
    ["wrong", 1],
    ["lỗi", 2],
    ["sửa", 2],
    ["sai", 1],
  ],
  feature: [
    ["feature", 2],
    ["implement", 2],
    ["introduce", 2],
    ["add", 1],
    ["new", 1],
    ["create", 1],
    ["support", 1],
    ["enable", 1],
    ["allow", 1],
    ["build", 1],
    ["tính năng", 2],
    ["thêm", 1],
    ["mới", 1],
  ],
  refactor: [
    ["refactor", 2],
    ["refactoring", 2],
    ["cleanup", 2],
    ["clean up", 2],
    ["restructure", 2],
    ["simplify", 2],
    ["extract", 2],
    ["rename", 2],
    ["tech debt", 2],
    ["reorganize", 2],
    ["tái cấu trúc", 2],
  ],
  chore: [
    ["chore", 2],
    ["upgrade", 2],
    ["bump", 2],
    ["dependency", 2],
    ["dependencies", 2],
    ["tooling", 2],
    ["maintenance", 2],
    ["config", 1],
    ["configuration", 1],
    ["ci", 1],
    ["pipeline", 1],
    ["migrate", 1],
    ["setup", 1],
    ["cấu hình", 2],
  ],
  docs: [
    ["docs", 2],
    ["documentation", 2],
    ["readme", 2],
    ["document", 1],
    ["guide", 1],
    ["tài liệu", 2],
  ],
  test: [
    ["test", 2],
    ["tests", 2],
    ["testing", 2],
    ["spec", 1],
    ["coverage", 2],
    ["e2e", 2],
    ["unit test", 2],
    ["integration test", 2],
    ["kiểm thử", 2],
  ],
};

const __dirname = dirname(fileURLToPath(import.meta.url));
const skillRoot = resolve(__dirname, "..");

/**
 * The workspace an invocation belongs to, found by walking up from where it was run. An agent works in whatever
 * directory the task put it in, and before this the CLI read `.vibe-kanban` relative to that directory alone: from a
 * subfolder it silently opened an empty database and reported that every ticket was missing.
 */
function findUpwards(from, marker) {
  let current = resolve(from);
  for (;;) {
    if (existsSync(join(current, marker))) return current;
    const parent = dirname(current);
    if (parent === current) return null;
    current = parent;
  }
}

function resolveWorkspaceRoot(from = process.cwd()) {
  return (
    findUpwards(from, join(".vibe-kanban", "vibe-kanban.sqlite")) ||
    findUpwards(from, ".vibe-kanban") ||
    findUpwards(from, ".git") ||
    resolve(from)
  );
}

const defaultDbPath = resolve(
  resolveWorkspaceRoot(),
  ".vibe-kanban",
  "vibe-kanban.sqlite",
);

// Workspace-level configuration the agent follows. Skills are directories under .agents/skills whose SKILL.md
// frontmatter (`name`, `description`) is the whole contract; task workflows are Markdown documents under
// .agents/workflows/**/*.md that an agent can read directly, and a skill points at one through its `workflow` frontmatter.
const workspaceRoot = process.env.VIBE_KANBAN_WORKSPACE
  ? resolve(process.env.VIBE_KANBAN_WORKSPACE)
  : resolveWorkspaceRoot();
const agentsDir = join(workspaceRoot, ".agents");
const skillsDir = join(agentsDir, "skills");
const skillTemplateDir = join(agentsDir, "templates", "plugin-skill");
const workflowsDir = join(agentsDir, "workflows");
const legacyWorkflowPath = join(agentsDir, "workflow.json");
const SKILL_LINK_TARGETS = {
  claude: join(workspaceRoot, ".claude", "skills"),
  codex: join(workspaceRoot, ".codex", "skills"),
};
const SKILL_NAME_PATTERN = /^[a-z0-9][a-z0-9-]{0,63}$/;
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
const INSTRUCTION_FILE_LIMIT = 1024 * 1024;
const INSTRUCTION_FILES = {
  agents: {
    file: "AGENTS.md",
    title: "Agent instructions",
    description: "Workspace-wide rules that every coding agent must follow.",
  },
  projects: {
    file: "PROJECTS.md",
    title: "Project instructions",
    description:
      "Project-specific commands, boundaries, and repository guidance.",
  },
};
const STAGE_GATES = ["none", "approval", "local_review", "ask_user"];
const END_KEY = "end";
const DEFAULT_WORKFLOW_NAME = "implementation";
const WORKFLOW_NAME_PATTERN = /^[a-z0-9][a-z0-9-]{0,63}$/;
const WORKFLOW_SETTING_KEYS = ["base_branch", "implementation_scope"];
const GENERATED_INTRO = (start) =>
  `Start at \`${start}\` and follow each stage's \`next\`. A branch chooses the next stage from its conditions; \`${END_KEY}\` finishes the task.`;
const handoffText = (node) =>
  node.next && node.next !== END_KEY
    ? `Run the \`${node.workflow}\` workflow (\`pnpm vk workflow ${node.workflow}\`) with this ticket, then come back and continue at \`${node.next}\`.`
    : `Hand the ticket to the \`${node.workflow}\` workflow (\`pnpm vk workflow ${node.workflow}\`) and follow it from its start stage. This workflow ends here.`;
const GATE_TEXT = {
  approval:
    "Gate: stop until the user approves the execution plan; `start` refuses an unapproved task.",
  local_review:
    "Gate: request the local review and stop until the user confirms; `add-commit` and `pr` refuse the task otherwise.",
  ask_user: "Gate: stop and ask the user before continuing past this stage.",
};
// The workflow that applies while .agents/workflows/ has no file. Saving from the UI writes it out as Markdown.
const BUILTIN_WORKFLOW = {
  name: DEFAULT_WORKFLOW_NAME,
  title: "Implementation",
  description:
    "Default workflow for turning an approved Vibe Kanban task into a reviewed pull request.",
  default: true,
  settings: { base_branch: "develop", implementation_scope: "source/**" },
  start: "intake",
  nodes: [
    {
      key: "intake",
      title: "Read the ticket and its source context",
      type: "stage",
      gate: "none",
      next: "explore",
      instructions:
        "Read the task with `get <id> --json`, its parent feature and group, and any external source ticket through the fitting plugin. Store source snapshots and evidence on the work ticket.",
    },
    {
      key: "explore",
      title: "Explore the codebase",
      type: "stage",
      gate: "none",
      next: "plan",
      instructions:
        "Recall project memory when a memory plugin exists, then explore the affected scope with CodeGraph first and targeted reads second. Use `smart-search` to find related tickets and likely parents.",
    },
    {
      key: "plan",
      title: "Specification and execution plan",
      type: "stage",
      gate: "approval",
      next: "blocked",
      instructions:
        "Rewrite the requirement into the specification and write the execution plan as top-level Markdown checklist steps grouped by the real projects inside the implementation scope. Stop for user approval.",
    },
    {
      key: "blocked",
      title: "Blocked on a decision only a human can make?",
      type: "branch",
      branches: [
        {
          label:
            "Yes: intent, scope, UX, data contract, integration, or risk is unresolved",
          next: "clarify",
        },
        { label: "No", next: "branch" },
      ],
    },
    {
      key: "clarify",
      title: "Blocking questions",
      type: "stage",
      gate: "ask_user",
      next: "plan",
      instructions:
        "Run the `clarification` workflow with this ticket id and the situation: classified questions go on the ticket, the ticket moves to `hold`, and nothing is coded until they are answered. Update the specification or plan with the answers, which sends the plan back for approval.",
    },
    {
      key: "branch",
      title: "Create the working branch",
      type: "stage",
      gate: "none",
      next: "implement",
      instructions:
        "Check out a conventional branch from the base branch (`<prefix>/vk-<id>-<short-title>`), record `--branch` and `--base-commit` on the ticket, and log the checkout step.",
    },
    {
      key: "implement",
      title: "Implement the approved plan",
      type: "stage",
      gate: "none",
      next: "verify",
      instructions:
        "Run `start`, then execute the checklist steps in order. Mark each step `in_progress` before starting it and `completed` after verifying it with `progress-log --step`.",
    },
    {
      key: "verify",
      title: "Focused verification",
      type: "stage",
      gate: "none",
      next: "local_review",
      instructions:
        "Run the project's checks for the changed scope (type check, lint, focused tests, build) and record the commands and results on the verification step.",
    },
    {
      key: "local_review",
      title: "Local user review",
      type: "stage",
      gate: "local_review",
      next: "reviewed",
      instructions:
        "Review the diff, then request the local review with the changed files, verification results, and how to try the change. Stop until the user answers.",
    },
    {
      key: "reviewed",
      title: "What did the local review say?",
      type: "branch",
      branches: [
        { label: "Confirmed", next: "commit" },
        { label: "Changes requested", next: "implement" },
      ],
    },
    {
      key: "commit",
      title: "Commit",
      type: "stage",
      gate: "none",
      next: "pr",
      instructions:
        "Stage only the task's files, commit with a ticket-aware conventional message, and record every commit with `add-commit`.",
    },
    {
      key: "pr",
      title: "Pull request",
      type: "stage",
      gate: "none",
      next: "close",
      instructions:
        "Push the branch, open the PR with GitHub CLI, record the PR, pipeline, and external actions on the ticket, and move the task to `in_review`.",
    },
    {
      key: "close",
      title: "Close",
      type: "stage",
      gate: "none",
      next: END_KEY,
      instructions:
        "Close the task only when the PR is merged or the user explicitly accepts the implementation.",
    },
  ],
};
function now() {
  return new Date().toISOString();
}

/**
 * `@file` is a convenience for someone typing a command, and it belongs to the CLI process only. Over HTTP a body
 * is written by whoever is holding a browser: expanding `@` there let any signed-in person read a file off the
 * server's disk into a ticket, and made a comment that simply starts with a name fail with ENOENT.
 */
let expandFileValues = true;
function useLiteralValues() {
  expandFileValues = false;
}

function readValue(value) {
  if (!value) return "";
  if (expandFileValues && value.startsWith("@")) {
    return readFileSync(resolve(process.cwd(), value.slice(1)), "utf8");
  }
  return value;
}

function dbPath() {
  return resolve(process.env.VIBE_KANBAN_DB || defaultDbPath);
}

function openDb() {
  const path = dbPath();
  mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  // The local server keeps a long-lived connection while agents run CLI commands against the same file.
  // WAL lets readers and one writer overlap, and busy_timeout makes both sides wait instead of failing with "database is locked".
  db.exec("PRAGMA busy_timeout = 5000");
  db.exec("PRAGMA journal_mode = WAL");
  db.exec("PRAGMA synchronous = NORMAL");
  db.exec("PRAGMA foreign_keys = ON");
  db.exec(`
    CREATE TABLE IF NOT EXISTS tickets (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      parent_id INTEGER REFERENCES tickets(id) ON DELETE SET NULL,
      title TEXT NOT NULL,
      type TEXT NOT NULL DEFAULT 'group',
      status TEXT NOT NULL DEFAULT 'open',
      user_reviewed INTEGER NOT NULL DEFAULT 0,
      progress_percent INTEGER,
      approved_revision_id INTEGER,
      raw_requirement TEXT NOT NULL DEFAULT '',
      specification TEXT NOT NULL DEFAULT '',
      execution_plan TEXT NOT NULL DEFAULT '',
      source_type TEXT,
      source_id TEXT,
      source_url TEXT,
      source_snapshot TEXT NOT NULL DEFAULT '',
      source_evidence TEXT NOT NULL DEFAULT '[]',
      user_comments TEXT NOT NULL DEFAULT '',
      open_questions TEXT NOT NULL DEFAULT '',
      local_review TEXT NOT NULL DEFAULT 'pending',
      local_review_note TEXT NOT NULL DEFAULT '',
      branch TEXT,
      base_commit TEXT,
      head_commit TEXT,
      pr_url TEXT,
      pr_number TEXT,
      pr_status TEXT,
      pipeline_status TEXT,
      pipeline_url TEXT,
      action_items TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS ticket_revisions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      ticket_id INTEGER NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
      kind TEXT NOT NULL,
      content TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS ticket_commits (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      ticket_id INTEGER NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
      commit_hash TEXT NOT NULL,
      parent_hash TEXT,
      branch TEXT,
      message TEXT,
      author TEXT,
      url TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS ticket_plan_steps (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      ticket_id INTEGER NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
      position INTEGER NOT NULL,
      title TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending',
      detail TEXT NOT NULL DEFAULT '',
      updated_at TEXT NOT NULL,
      UNIQUE(ticket_id, position)
    );

    CREATE TABLE IF NOT EXISTS ticket_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      ticket_id INTEGER NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
      type TEXT NOT NULL,
      actor TEXT NOT NULL,
      payload TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS workspace_revisions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      kind TEXT NOT NULL,
      name TEXT NOT NULL,
      change TEXT NOT NULL,
      actor TEXT NOT NULL DEFAULT 'user',
      summary TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS workspace_settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS gateway_credentials (
      id TEXT PRIMARY KEY,
      label TEXT NOT NULL,
      ciphertext TEXT NOT NULL,
      nonce TEXT NOT NULL,
      auth_tag TEXT NOT NULL,
      algorithm TEXT NOT NULL,
      key_version INTEGER NOT NULL DEFAULT 1,
      secret_hint TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS gateway_auth_sessions (
      id TEXT PRIMARY KEY,
      token_hash TEXT NOT NULL UNIQUE,
      created_at TEXT NOT NULL,
      expires_at TEXT NOT NULL,
      last_seen_at TEXT NOT NULL,
      revoked_at TEXT,
      remote_address TEXT NOT NULL DEFAULT '',
      user_agent TEXT NOT NULL DEFAULT ''
    );

    -- A person in this workspace. Created when someone redeems an invite and names themselves; the owner row is
    -- created on demand for whoever holds the workspace password or is sitting at the machine.
    CREATE TABLE IF NOT EXISTS workspace_members (
      id TEXT PRIMARY KEY,
      display_name TEXT NOT NULL,
      role TEXT NOT NULL CHECK(role IN ('owner','editor','viewer')),
      invite_id TEXT,
      color TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      last_seen_at TEXT NOT NULL,
      revoked_at TEXT
    );

    -- A link that lets one or more people join. The token itself is never stored, only its hash, so a link that is
    -- lost is lost: revoke it and issue another.
    CREATE TABLE IF NOT EXISTS workspace_invites (
      id TEXT PRIMARY KEY,
      token_hash TEXT NOT NULL UNIQUE,
      label TEXT NOT NULL DEFAULT '',
      role TEXT NOT NULL CHECK(role IN ('editor','viewer')),
      created_at TEXT NOT NULL,
      expires_at TEXT,
      max_uses INTEGER,
      uses INTEGER NOT NULL DEFAULT 0,
      ticket_id INTEGER,
      revoked_at TEXT
    );

    -- Something waiting on one named person. The open-questions feature already says which kind of person should
    -- answer; this says which person, which is what makes it actionable rather than a category.
    -- Another Vibe Kanban, on somebody else's machine, that this one has paired with.
    --
    -- Not a client and not a server: each side keeps its own database, its own providers and its own agents, and
    -- holds one secret for calling the other and the hash of the one it expects back. Either side can hang up.
    CREATE TABLE IF NOT EXISTS workspace_peers (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      url TEXT NOT NULL,
      -- What we send them. What we expect from them is only ever stored hashed.
      our_token TEXT NOT NULL,
      their_token_hash TEXT NOT NULL,
      direction TEXT NOT NULL CHECK(direction IN ('invited','accepted')),
      created_at TEXT NOT NULL,
      last_ping_at TEXT,
      last_pong_at TEXT,
      revoked_at TEXT,
      UNIQUE(url)
    );

    -- A code one workspace mints for another to redeem. Single use by default: a pairing is between two machines.
    CREATE TABLE IF NOT EXISTS workspace_peer_invites (
      id TEXT PRIMARY KEY,
      token_hash TEXT NOT NULL UNIQUE,
      label TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      expires_at TEXT,
      used_at TEXT,
      used_by TEXT,
      revoked_at TEXT
    );

    -- Who is working a ticket alongside us, and on which machine.
    --
    -- Co-work starts from a ticket: this workspace asks another to take a part of it. Each side keeps its own row,
    -- because each side has its own view of what it agreed to and its own agent doing the work.
    -- A link between two whole workspaces about one ticket. Neither side can read anything of the other's
    -- workspace through it: what crosses is only what this row's endpoints deliberately send about this ticket.
    CREATE TABLE IF NOT EXISTS ticket_cowork (
      id TEXT PRIMARY KEY,
      -- The ticket on THIS machine. Null on a received invitation until it has been copied here.
      ticket_id INTEGER,
      -- Where they answered last. A cache: the code below is what finds them when this goes stale.
      peer_url TEXT NOT NULL,
      peer_name TEXT NOT NULL,
      -- What they are called on the network, independent of where they are.
      peer_code TEXT NOT NULL DEFAULT '',
      -- 'sent' when we asked them, 'received' when they asked us.
      direction TEXT NOT NULL CHECK(direction IN ('sent','received')),
      status TEXT NOT NULL CHECK(status IN ('invited','accepted','declined','working','reviewing','done')),
      -- What this side was asked to look at, once the election has decided the shape.
      part TEXT NOT NULL DEFAULT '',
      -- The same ticket as they know it, which is a different number on their machine.
      remote_ticket_id INTEGER,
      -- The secret we present when we call them.
      our_token TEXT NOT NULL DEFAULT '',
      -- The hash of the secret we accept from them. Never the secret itself.
      their_token_hash TEXT NOT NULL DEFAULT '',
      -- CODE#secret: who to find, and the one thing it opens. Shown once, on the sending side.
      join_code TEXT NOT NULL DEFAULT '',
      title TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      last_sync_at TEXT,
      -- When we last called them, and when they last answered. Silence is what decides they are gone.
      last_ping_at TEXT,
      last_pong_at TEXT,
      UNIQUE(direction, ticket_id, peer_code),
      UNIQUE(direction, peer_code, remote_ticket_id)
    );

    -- The work, divided. One flat list per link, each item belonging to one workspace by its code.
    --
    -- Deliberately not a shared task tree: two workspaces agreeing on ordering and parentage across a link that
    -- is offline half the time is a distributed data structure, and this needs to answer one question — who is
    -- doing what, and how far along. Items merge by the clock, per item, so both sides can edit at once and
    -- still converge; a flat list makes that a few lines rather than a protocol.
    CREATE TABLE IF NOT EXISTS cowork_parts (
      id TEXT PRIMARY KEY,
      cowork_id TEXT NOT NULL REFERENCES ticket_cowork(id) ON DELETE CASCADE,
      -- The workspace code of whoever it belongs to, which means the same thing on both machines.
      owner_code TEXT NOT NULL DEFAULT '',
      title TEXT NOT NULL,
      status TEXT NOT NULL CHECK(status IN ('todo','doing','blocked','review','done')),
      progress INTEGER NOT NULL DEFAULT 0,
      -- Part ids this one cannot start before, whosever they are. Ids are uuids minted once and merged by id,
      -- so they mean the same thing on every machine and need no translation.
      depends_on TEXT NOT NULL DEFAULT '[]',
      -- Which revision of the plan this part belongs to. Editing a part moves the plan on, and approvals of an
      -- older revision stop counting — otherwise "everybody approved" quietly stops being about anything.
      plan_revision INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    -- An agent parked until something it needs happens.
    --
    -- The same row whether it is waiting for somebody's part, for an answer to a question, or for a plan to be
    -- approved. A table rather than memory because a wait outlives a restart, and a wait nobody ever answers is
    -- the failure this whole mechanism exists to avoid: on start, waits whose session is gone are woken as
    -- abandoned rather than forgotten.
    CREATE TABLE IF NOT EXISTS cowork_waits (
      id TEXT PRIMARY KEY,
      ticket_id INTEGER NOT NULL,
      cowork_id TEXT,
      kind TEXT NOT NULL CHECK(kind IN ('part','reply','approval')),
      -- What is being waited for: part ids, a message id, or a plan revision.
      waiting_on TEXT NOT NULL DEFAULT '[]',
      -- The parked gateway session, or null when a terminal is blocking instead.
      session_id TEXT,
      request_id TEXT,
      -- Every wait has one. Reaching it wakes the waiter with bad news; it never just hangs.
      deadline_at TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'waiting' CHECK(status IN ('waiting','ready','failed','abandoned')),
      reason TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      resolved_at TEXT
    );

    -- What the two sides say to each other about the ticket: people talking, agents' turns, the parts being
    -- handed out, the reviews coming back. This is the shared context, and it is the only thing that is shared.
    CREATE TABLE IF NOT EXISTS cowork_messages (
      id TEXT PRIMARY KEY,
      cowork_id TEXT NOT NULL REFERENCES ticket_cowork(id) ON DELETE CASCADE,
      -- 'ours' when this side wrote it, 'theirs' when it arrived over the link.
      origin TEXT NOT NULL CHECK(origin IN ('ours','theirs')),
      kind TEXT NOT NULL CHECK(kind IN ('note','agent','part','review','status')),
      author TEXT NOT NULL DEFAULT '',
      body TEXT NOT NULL DEFAULT '',
      metadata TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS workspace_mentions (
      id TEXT PRIMARY KEY,
      member_id TEXT NOT NULL REFERENCES workspace_members(id) ON DELETE CASCADE,
      kind TEXT NOT NULL CHECK(kind IN ('mention','handoff')),
      subject_type TEXT NOT NULL,
      subject_id TEXT NOT NULL,
      text TEXT NOT NULL DEFAULT '',
      created_by TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      read_at TEXT,
      resolved_at TEXT
    );

    CREATE TABLE IF NOT EXISTS gateway_audit_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      action TEXT NOT NULL,
      status TEXT NOT NULL,
      actor TEXT NOT NULL,
      remote_address TEXT NOT NULL DEFAULT '',
      detail TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS gateway_providers (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      protocol TEXT NOT NULL,
      base_url TEXT NOT NULL,
      credential_id TEXT REFERENCES gateway_credentials(id) ON DELETE SET NULL,
      timeout_ms INTEGER NOT NULL DEFAULT 30000,
      runtime_env TEXT NOT NULL DEFAULT '{}',
      enabled INTEGER NOT NULL DEFAULT 1,
      health_status TEXT NOT NULL DEFAULT 'unknown',
      health_checked_at TEXT,
      health_latency_ms INTEGER,
      health_error TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS gateway_models (
      id TEXT PRIMARY KEY,
      provider_id TEXT NOT NULL REFERENCES gateway_providers(id) ON DELETE CASCADE,
      upstream_id TEXT NOT NULL,
      display_name TEXT NOT NULL,
      capabilities TEXT NOT NULL,
      pricing TEXT,
      enabled INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      UNIQUE(provider_id, upstream_id)
    );

    CREATE TABLE IF NOT EXISTS gateway_routes (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      model_id TEXT NOT NULL REFERENCES gateway_models(id) ON DELETE CASCADE,
      description TEXT NOT NULL DEFAULT '',
      enabled INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS gateway_policies (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      strategy TEXT NOT NULL CHECK(strategy IN ('fixed','capability','fallback','weighted')),
      targets TEXT NOT NULL DEFAULT '[]',
      requirements TEXT NOT NULL DEFAULT '{}',
      max_estimated_cost_usd REAL,
      max_concurrency INTEGER,
      enabled INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS gateway_conversations (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      ticket_id INTEGER REFERENCES tickets(id) ON DELETE SET NULL,
      archived INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS gateway_workspaces (
      id TEXT PRIMARY KEY,
      root TEXT NOT NULL,
      permission_mode TEXT NOT NULL CHECK(permission_mode IN ('read-only','workspace-write','full-workspace')),
      network_mode TEXT NOT NULL CHECK(network_mode IN ('restricted','enabled')),
      approval_mode TEXT NOT NULL CHECK(approval_mode IN ('untrusted','on-failure','on-request','never')),
      reasoning_effort TEXT NOT NULL DEFAULT 'medium' CHECK(reasoning_effort IN ('low','medium','high')),
      web_search INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS gateway_runs (
      id TEXT PRIMARY KEY,
      conversation_id TEXT NOT NULL REFERENCES gateway_conversations(id) ON DELETE CASCADE,
      ticket_id INTEGER REFERENCES tickets(id) ON DELETE SET NULL,
      kind TEXT NOT NULL CHECK(kind IN ('proxy','agent')),
      status TEXT NOT NULL CHECK(status IN ('queued','routing','connecting','streaming','starting','running','waiting_for_input','stopping','completed','failed','cancelled','interrupted','orphaned')),
      idempotency_key TEXT UNIQUE,
      provider_id TEXT REFERENCES gateway_providers(id) ON DELETE SET NULL,
      model_id TEXT REFERENCES gateway_models(id) ON DELETE SET NULL,
      route_id TEXT REFERENCES gateway_routes(id) ON DELETE SET NULL,
      runtime_id TEXT,
      context_snapshot TEXT NOT NULL DEFAULT '{}',
      retry_of TEXT REFERENCES gateway_runs(id) ON DELETE SET NULL,
      cancel_requested_at TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      completed_at TEXT
    );

    CREATE TABLE IF NOT EXISTS gateway_agent_sessions (
      id TEXT PRIMARY KEY,
      run_id TEXT NOT NULL UNIQUE REFERENCES gateway_runs(id) ON DELETE CASCADE,
      runtime_id TEXT NOT NULL,
      workspace_id TEXT NOT NULL REFERENCES gateway_workspaces(id) ON DELETE RESTRICT,
      status TEXT NOT NULL CHECK(status IN ('queued','starting','running','waiting_for_input','stopping','completed','failed','cancelled','interrupted','orphaned')),
      resume_id TEXT,
      process_id INTEGER,
      started_at TEXT,
      last_seen_at TEXT NOT NULL,
      completed_at TEXT
    );

    -- Who is steering an agent session right now. One holder at a time: two people typing into one agent turn
    -- produces instructions that contradict each other halfway through a tool call. Watching together is the
    -- common case and needs no row here; steering does.
    CREATE TABLE IF NOT EXISTS gateway_session_claims (
      session_id TEXT PRIMARY KEY REFERENCES gateway_agent_sessions(id) ON DELETE CASCADE,
      member_id TEXT NOT NULL,
      claimed_at TEXT NOT NULL,
      heartbeat_at TEXT NOT NULL,
      released_at TEXT
    );

    CREATE TABLE IF NOT EXISTS gateway_messages (
      id TEXT PRIMARY KEY,
      conversation_id TEXT NOT NULL REFERENCES gateway_conversations(id) ON DELETE CASCADE,
      run_id TEXT REFERENCES gateway_runs(id) ON DELETE SET NULL,
      sequence INTEGER NOT NULL,
      role TEXT NOT NULL CHECK(role IN ('system','user','assistant','tool')),
      content TEXT NOT NULL,
      metadata TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL,
      UNIQUE(conversation_id, sequence)
    );

    CREATE TABLE IF NOT EXISTS gateway_run_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      run_id TEXT NOT NULL REFERENCES gateway_runs(id) ON DELETE CASCADE,
      sequence INTEGER NOT NULL,
      type TEXT NOT NULL,
      payload TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL,
      UNIQUE(run_id, sequence)
    );

    CREATE TABLE IF NOT EXISTS assist_suggestions (
      id TEXT PRIMARY KEY,
      kind TEXT NOT NULL,
      subject_type TEXT NOT NULL,
      subject_id TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'open' CHECK(status IN ('open','accepted','dismissed','failed')),
      title TEXT NOT NULL DEFAULT '',
      body TEXT NOT NULL DEFAULT '',
      payload TEXT NOT NULL DEFAULT '{}',
      model_id TEXT NOT NULL DEFAULT '',
      run_id TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS assist_suggestions_subject ON assist_suggestions(subject_type, subject_id, status);

    CREATE TABLE IF NOT EXISTS ticket_embeddings (
      ticket_id INTEGER PRIMARY KEY REFERENCES tickets(id) ON DELETE CASCADE,
      model_id TEXT NOT NULL,
      digest TEXT NOT NULL,
      vector TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS gateway_inputs (
      id TEXT PRIMARY KEY,
      session_id TEXT NOT NULL REFERENCES gateway_agent_sessions(id) ON DELETE CASCADE,
      request_id TEXT NOT NULL,
      prompt TEXT NOT NULL,
      request_kind TEXT NOT NULL DEFAULT 'text',
      metadata TEXT NOT NULL DEFAULT '{}',
      sensitive INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','answered','delivered','cancelled')),
      response TEXT,
      created_at TEXT NOT NULL,
      answered_at TEXT,
      UNIQUE(session_id, request_id)
    );

    CREATE TABLE IF NOT EXISTS gateway_tool_activity (
      id TEXT PRIMARY KEY,
      run_id TEXT NOT NULL REFERENCES gateway_runs(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      status TEXT NOT NULL CHECK(status IN ('requested','running','completed','failed','cancelled')),
      summary TEXT NOT NULL DEFAULT '',
      started_at TEXT,
      completed_at TEXT,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS gateway_usage (
      run_id TEXT PRIMARY KEY REFERENCES gateway_runs(id) ON DELETE CASCADE,
      input_tokens INTEGER NOT NULL DEFAULT 0,
      cached_input_tokens INTEGER NOT NULL DEFAULT 0,
      output_tokens INTEGER NOT NULL DEFAULT 0,
      total_tokens INTEGER NOT NULL DEFAULT 0,
      estimated_cost_usd REAL,
      latency_ms INTEGER,
      final INTEGER NOT NULL DEFAULT 0,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS gateway_execution_leases (
      id TEXT PRIMARY KEY,
      run_id TEXT NOT NULL UNIQUE REFERENCES gateway_runs(id) ON DELETE CASCADE,
      ticket_id INTEGER NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
      role TEXT NOT NULL CHECK(role IN ('primary','specialist','aggregation')),
      specialist_key TEXT,
      parent_lease_id TEXT REFERENCES gateway_execution_leases(id) ON DELETE CASCADE,
      state TEXT NOT NULL CHECK(state IN ('pending','leased','running','completed','failed','cancelled','expired')),
      idempotency_key TEXT NOT NULL UNIQUE,
      attempt INTEGER NOT NULL DEFAULT 1,
      priority INTEGER NOT NULL DEFAULT 0,
      leased_by TEXT,
      lease_expires_at TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      completed_at TEXT
    );

    CREATE TABLE IF NOT EXISTS gateway_limits (
      id TEXT PRIMARY KEY,
      scope_type TEXT NOT NULL CHECK(scope_type IN ('global','provider','model','runtime','policy')),
      scope_id TEXT NOT NULL DEFAULT '',
      budget_usd REAL,
      max_concurrency INTEGER,
      timeout_ms INTEGER,
      max_retries INTEGER,
      retention_days INTEGER,
      enabled INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      UNIQUE(scope_type, scope_id)
    );

    CREATE INDEX IF NOT EXISTS gateway_execution_leases_state_idx ON gateway_execution_leases(state, priority DESC, created_at);
    CREATE INDEX IF NOT EXISTS gateway_execution_leases_ticket_idx ON gateway_execution_leases(ticket_id, created_at);
    CREATE INDEX IF NOT EXISTS gateway_limits_scope_idx ON gateway_limits(scope_type, scope_id, enabled);

    CREATE INDEX IF NOT EXISTS gateway_auth_sessions_token_hash_idx ON gateway_auth_sessions(token_hash);
    CREATE INDEX IF NOT EXISTS workspace_members_active_idx ON workspace_members(revoked_at, last_seen_at DESC);
    CREATE INDEX IF NOT EXISTS workspace_invites_token_hash_idx ON workspace_invites(token_hash);
    CREATE INDEX IF NOT EXISTS ticket_cowork_ticket_idx ON ticket_cowork(ticket_id, status);
    CREATE INDEX IF NOT EXISTS cowork_messages_idx ON cowork_messages(cowork_id, created_at);
    CREATE INDEX IF NOT EXISTS cowork_parts_idx ON cowork_parts(cowork_id, updated_at);
    CREATE INDEX IF NOT EXISTS cowork_waits_idx ON cowork_waits(ticket_id, status, deadline_at);
    CREATE INDEX IF NOT EXISTS workspace_peers_live_idx ON workspace_peers(revoked_at, last_pong_at DESC);
    CREATE INDEX IF NOT EXISTS workspace_mentions_inbox_idx ON workspace_mentions(member_id, resolved_at, created_at DESC);
    CREATE INDEX IF NOT EXISTS gateway_audit_events_created_at_idx ON gateway_audit_events(created_at DESC);
    CREATE INDEX IF NOT EXISTS gateway_models_provider_idx ON gateway_models(provider_id, enabled);
    CREATE INDEX IF NOT EXISTS gateway_routes_model_idx ON gateway_routes(model_id, enabled);
    CREATE INDEX IF NOT EXISTS gateway_policies_enabled_idx ON gateway_policies(enabled, name);
    CREATE INDEX IF NOT EXISTS gateway_providers_enabled_idx ON gateway_providers(enabled);
    CREATE INDEX IF NOT EXISTS gateway_conversations_ticket_idx ON gateway_conversations(ticket_id, updated_at DESC);
    CREATE INDEX IF NOT EXISTS gateway_runs_conversation_idx ON gateway_runs(conversation_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS gateway_runs_status_idx ON gateway_runs(status, updated_at);
    CREATE INDEX IF NOT EXISTS gateway_messages_conversation_idx ON gateway_messages(conversation_id, sequence);
    CREATE INDEX IF NOT EXISTS gateway_run_events_run_idx ON gateway_run_events(run_id, sequence);
    CREATE INDEX IF NOT EXISTS gateway_sessions_status_idx ON gateway_agent_sessions(status, last_seen_at);
    CREATE INDEX IF NOT EXISTS gateway_inputs_pending_idx ON gateway_inputs(session_id, status, created_at);
    CREATE INDEX IF NOT EXISTS gateway_tool_run_idx ON gateway_tool_activity(run_id, updated_at);
  `);
  migrateCoworkSessions(db);
  ensureColumn(db, "ticket_cowork", "last_ping_at", "TEXT");
  // The last thing they told us about themselves: their ticket's state, and whether their agent is running.
  ensureColumn(db, "ticket_cowork", "their_state", "TEXT NOT NULL DEFAULT '{}'");
  // Who does what in the orchestration: the side that opened the co-work leads it.
  ensureColumn(db, "ticket_cowork", "plan_revision", "INTEGER NOT NULL DEFAULT 0");
  ensureColumn(db, "ticket_cowork", "approved_revision", "INTEGER NOT NULL DEFAULT 0");
  ensureColumn(db, "cowork_parts", "depends_on", "TEXT NOT NULL DEFAULT '[]'");
  ensureColumn(db, "cowork_parts", "plan_revision", "INTEGER NOT NULL DEFAULT 0");
  ensureColumn(db, "ticket_cowork", "last_pong_at", "TEXT");
  ensureColumn(
    db,
    "gateway_providers",
    "runtime_env",
    "TEXT NOT NULL DEFAULT '{}'",
  );
  ensureColumn(
    db,
    "gateway_workspaces",
    "reasoning_effort",
    "TEXT NOT NULL DEFAULT 'medium'",
  );
  ensureColumn(
    db,
    "gateway_workspaces",
    "web_search",
    "INTEGER NOT NULL DEFAULT 0",
  );
  ensureColumn(db, "tickets", "type", "TEXT NOT NULL DEFAULT 'group'");
  ensureColumn(
    db,
    "tickets",
    "parent_id",
    "INTEGER REFERENCES tickets(id) ON DELETE SET NULL",
  );
  ensureColumn(db, "tickets", "progress_percent", "INTEGER");
  ensureColumn(db, "tickets", "pr_url", "TEXT");
  ensureColumn(db, "tickets", "pr_number", "TEXT");
  ensureColumn(db, "tickets", "pr_status", "TEXT");
  ensureColumn(db, "tickets", "pipeline_status", "TEXT");
  ensureColumn(db, "tickets", "pipeline_url", "TEXT");
  ensureColumn(db, "tickets", "action_items", "TEXT NOT NULL DEFAULT ''");
  ensureColumn(db, "tickets", "user_comments", "TEXT NOT NULL DEFAULT ''");
  ensureColumn(db, "tickets", "open_questions", "TEXT NOT NULL DEFAULT ''");
  ensureColumn(db, "tickets", "source_evidence", "TEXT NOT NULL DEFAULT '[]'");
  ensureColumn(db, "tickets", "kind", "TEXT");
  ensureColumn(
    db,
    "tickets",
    "local_review",
    "TEXT NOT NULL DEFAULT 'pending'",
  );
  ensureColumn(db, "tickets", "local_review_note", "TEXT NOT NULL DEFAULT ''");
  // The workflow a started task follows, and the last workspace revision it has seen.
  ensureColumn(db, "tickets", "workflow_name", "TEXT");
  ensureColumn(db, "tickets", "workflow_version", "TEXT");
  ensureColumn(db, "tickets", "workspace_revision", "INTEGER");
  ensureColumn(db, "ticket_commits", "url", "TEXT");
  ensureColumn(
    db,
    "gateway_inputs",
    "request_kind",
    "TEXT NOT NULL DEFAULT 'text'",
  );
  ensureColumn(db, "gateway_inputs", "metadata", "TEXT NOT NULL DEFAULT '{}'");
  // Which person a browser session belongs to. Null on databases that predate members, and on the owner's own
  // loopback session, which needs no row to be trusted.
  ensureColumn(db, "gateway_auth_sessions", "member_id", "TEXT");
  // An invite made from a ticket remembers which one, so joining lands there instead of on the board.
  ensureColumn(db, "workspace_invites", "ticket_id", "INTEGER");
  // An invite can hand over one ticket rather than the whole workspace, and the member it creates remembers which.
  ensureColumn(
    db,
    "workspace_invites",
    "scope",
    "TEXT NOT NULL DEFAULT 'workspace'",
  );
  ensureColumn(db, "workspace_members", "scope_ticket_id", "INTEGER");
  migrateLegacyTypes(db);
  backfillPlanSteps(db);
  return db;
}

// Older databases used US / use_case / uat_feedback / qc_feedback ticket types.
function migrateLegacyTypes(db) {
  db.exec(`
    UPDATE tickets SET type = 'group' WHERE type = 'US';
    UPDATE tickets SET type = 'feature' WHERE type = 'use_case';
    UPDATE tickets SET type = CASE WHEN parent_id IS NULL THEN 'group' ELSE 'feature' END
      WHERE type IN ('uat_feedback', 'qc_feedback');
  `);
}

function ensureColumn(db, table, column, definition) {
  const columns = db.prepare(`PRAGMA table_info(${table})`).all();
  if (!columns.some((row) => row.name === column)) {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
  }
}

function normalizeType(type) {
  const value = type || "group";
  if (!TICKET_TYPES.includes(value)) {
    fail(
      `invalid ticket type: ${value}. Expected one of: ${TICKET_TYPES.join(", ")}`,
    );
  }
  return value;
}

function normalizeKind(value) {
  if (value === undefined || value === null || value === "") return null;
  if (!KINDS.includes(value)) {
    fail(`invalid ticket kind: ${value}. Expected one of: ${KINDS.join(", ")}`);
  }
  return value;
}

function signalHits(text, signal) {
  if (!text) return 0;
  if (/[^a-z0-9 ]/u.test(signal) || signal.includes(" ")) {
    return text.split(signal).length - 1;
  }
  return (text.match(new RegExp(`\\b${signal}\\b`, "g")) || []).length;
}

function detectKind({ title = "", body = "" } = {}) {
  const titleText = String(title).toLowerCase();
  const bodyText = String(body).toLowerCase();
  const scores = [];
  for (const kind of KINDS) {
    let score = 0;
    const evidence = [];
    for (const [signal, weight] of KIND_SIGNALS[kind]) {
      const inTitle = signalHits(titleText, signal);
      const inBody = signalHits(bodyText, signal);
      if (inTitle) {
        score += weight * 2 * inTitle;
        evidence.push(`title:${signal}`);
      }
      if (inBody) {
        score += weight * Math.min(inBody, 3);
        evidence.push(`body:${signal}`);
      }
    }
    scores.push({ kind, score, evidence });
  }
  scores.sort(
    (a, b) =>
      b.score - a.score || KINDS.indexOf(a.kind) - KINDS.indexOf(b.kind),
  );
  const [top, second] = scores;
  if (!top || top.score === 0) {
    return { kind: null, confidence: "none", evidence: [], scores: {} };
  }
  const ratio =
    second && second.score > 0 ? top.score / second.score : Infinity;
  const confidence =
    ratio >= 2 && top.score >= 4 ? "high" : ratio > 1 ? "medium" : "low";
  return {
    kind: top.kind,
    confidence,
    evidence: top.evidence,
    scores: Object.fromEntries(
      scores
        .filter((entry) => entry.score > 0)
        .map((entry) => [entry.kind, entry.score]),
    ),
  };
}

function normalizeParentId(value) {
  if (value === undefined || value === null || value === "") return null;
  const id = Number(value);
  if (!Number.isInteger(id) || id <= 0) fail(`invalid parent id: ${value}`);
  return id;
}

function normalizeProgress(value) {
  if (value === undefined || value === null || value === "") return null;
  const progress = Number(value);
  if (!Number.isInteger(progress) || progress < 0 || progress > 100)
    fail(`invalid progress percent: ${value}`);
  return progress;
}

function validateParent(db, parentId, type, ownId = null) {
  if (!parentId) {
    if (type === "feature") fail("feature tickets must have a group parent");
    return null;
  }
  if (ownId && Number(parentId) === Number(ownId))
    fail("ticket cannot be its own parent");
  const parent = db
    .prepare("SELECT id, type FROM tickets WHERE id = ?")
    .get(parentId);
  if (!parent) fail(`parent ticket not found: ${parentId}`);
  if (type === "group") fail("group tickets must not have a parent");
  if (type === "feature" && parent.type !== "group")
    fail("feature tickets must be linked under a group ticket");
  if (type === "task" && !["group", "feature"].includes(parent.type)) {
    fail(
      "task tickets may be top-level or linked under group or feature tickets",
    );
  }
  return parentId;
}

function gitValue(args) {
  try {
    return (
      execFileSync("git", args, {
        cwd: process.cwd(),
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
      }).trim() || null
    );
  } catch {
    return null;
  }
}

function currentGit() {
  return {
    branch: gitValue(["branch", "--show-current"]),
    head_commit: gitValue(["rev-parse", "HEAD"]),
    remote_url: gitValue(["remote", "get-url", "origin"]),
  };
}

function commitWebUrl(remoteUrl, hash) {
  if (!remoteUrl || !hash) return null;
  const normalized = remoteUrl
    .replace(/^git@([^:]+):/, "https://$1/")
    .replace(/^ssh:\/\/git@([^/]+)\//, "https://$1/")
    .replace(/\.git$/, "");
  return /^https?:\/\//.test(normalized)
    ? `${normalized}/commit/${hash}`
    : null;
}

function boolRow(row) {
  if (!row) return row;
  let sourceEvidence = [];
  try {
    sourceEvidence = JSON.parse(row.source_evidence || "[]");
  } catch {
    sourceEvidence = [];
  }
  return {
    ...row,
    user_reviewed: Boolean(row.user_reviewed),
    kind: row.kind || null,
    raw_requirement: row.raw_requirement || "",
    specification: row.specification || "",
    execution_plan: row.execution_plan || "",
    source_snapshot: row.source_snapshot || "",
    source_evidence: Array.isArray(sourceEvidence) ? sourceEvidence : [],
    user_comments: row.user_comments || "",
    open_questions: row.open_questions || "",
    local_review: row.local_review || "pending",
    local_review_note: row.local_review_note || "",
    action_items: row.action_items || "",
    workflow_name: row.workflow_name || null,
    workflow_version: row.workflow_version || null,
    workspace_revision: row.workspace_revision ?? null,
  };
}

function recordEvent(db, ticketId, type, payload = {}, actor = "agent") {
  db.prepare(
    "INSERT INTO ticket_events(ticket_id, type, actor, payload, created_at) VALUES (?, ?, ?, ?, ?)",
  ).run(ticketId, type, actor, JSON.stringify(payload), now());
}

function revision(db, ticketId, kind, content) {
  const result = db
    .prepare(
      "INSERT INTO ticket_revisions(ticket_id, kind, content, created_at) VALUES (?, ?, ?, ?)",
    )
    .run(ticketId, kind, content, now());
  return Number(result.lastInsertRowid);
}

function normalizeSourceEvidence(value) {
  if (value === undefined) return undefined;
  const raw = readValue(value).trim();
  if (!raw) return [];
  let items;
  try {
    items = JSON.parse(raw);
  } catch {
    fail("source evidence must be a JSON array or @file containing JSON");
  }
  if (!Array.isArray(items)) fail("source evidence must be a JSON array");
  return items.map((item, index) => {
    if (!item || typeof item !== "object")
      fail(`source evidence item ${index + 1} must be an object`);
    const url = String(item.url || "").trim();
    if (!/^https?:\/\//i.test(url))
      fail(`source evidence item ${index + 1} requires an http(s) url`);
    const type = item.type === "image" ? "image" : "link";
    return {
      type,
      url,
      label: String(item.label || "").trim(),
      description: String(item.description || "").trim(),
    };
  });
}

function parsePlanSteps(plan) {
  return String(plan || "")
    .split("\n")
    .map((line) => line.match(/^-\s*\[([ xX])\]\s+(.+?)\s*$/))
    .filter(Boolean)
    .map((match, index) => ({
      position: index + 1,
      title: match[2],
      status: match[1].toLowerCase() === "x" ? "completed" : "pending",
    }));
}

function syncPlanSteps(db, ticketId, plan) {
  const parsed = parsePlanSteps(plan);
  const existing = db
    .prepare(
      "SELECT position, title, status, detail FROM ticket_plan_steps WHERE ticket_id = ? ORDER BY position",
    )
    .all(ticketId);
  db.prepare("DELETE FROM ticket_plan_steps WHERE ticket_id = ?").run(ticketId);
  const insert = db.prepare(
    "INSERT INTO ticket_plan_steps(ticket_id, position, title, status, detail, updated_at) VALUES (?, ?, ?, ?, ?, ?)",
  );
  for (const step of parsed) {
    const previous = existing.find((item) => item.title === step.title);
    insert.run(
      ticketId,
      step.position,
      step.title,
      previous?.status || step.status,
      previous?.detail || "",
      now(),
    );
  }
}

function backfillPlanSteps(db) {
  const tickets = db
    .prepare(
      "SELECT id, execution_plan FROM tickets WHERE execution_plan <> ''",
    )
    .all();
  for (const ticket of tickets) {
    const count = Number(
      db
        .prepare(
          "SELECT COUNT(*) AS count FROM ticket_plan_steps WHERE ticket_id = ?",
        )
        .get(ticket.id).count,
    );
    if (!count && parsePlanSteps(ticket.execution_plan).length)
      syncPlanSteps(db, ticket.id, ticket.execution_plan);
  }
}

// The plan stage asks for a specification and a top-level checklist. `approve` enforces the checklist at the end of
// planning; saying it here means the agent hears it while it is still writing, not after.
function lintExecutionPlan(ticket, plan) {
  const warnings = [];
  if (!parsePlanSteps(plan).length) {
    warnings.push(
      "the execution plan has no top-level checklist item (`- [ ]` at column 0), so `approve` will reject it",
    );
  }
  if (!String(ticket.specification || "").trim()) {
    warnings.push(
      "this task has no specification; the plan stage asks you to rewrite the requirement before planning against it",
    );
  }
  return warnings;
}

function reportPlanLint(ticket, plan) {
  if (ticket.type !== "task" || !String(plan || "").trim()) return;
  const warnings = lintExecutionPlan(ticket, plan);
  // Printed on stderr so `--json` and `--quiet` output stay clean while the agent still hears it.
  if (warnings.length)
    console.error(
      `execution plan does not match the plan stage yet:\n- ${warnings.join("\n- ")}`,
    );
}

// The workflow, and the stage the ticket is actually sitting at, delivered where every flow already looks: `get`.
function gateStageInChain(name) {
  const collection = listWorkflows();
  return (gate) => {
    for (const workflow of workflowChain(name, collection)) {
      const stage = workflow.nodes.find(
        (node) => node.reachable && node.gate === gate,
      );
      if (stage) return { stage, workflow };
    }
    return null;
  };
}

function ticketGuidance(ticket) {
  if (!ticket.workflow_name) {
    return {
      name: null,
      version: null,
      path: null,
      read: "pnpm vk workflows",
      reason:
        "this ticket does not name a workflow; pick the one that matches what the user asked for",
      stage: null,
    };
  }
  const workflow = workflowForTicket(ticket);
  const stageWithGate = gateStageInChain(workflow.name);
  let found = null;
  let reason = "";
  if (
    ticket.type === "task" &&
    !["closed", "cancelled"].includes(ticket.status)
  ) {
    if (!ticket.user_reviewed) {
      found = stageWithGate("approval") || {
        stage:
          workflow.nodes.find((node) => node.key === workflow.start) || null,
        workflow,
      };
      reason = String(ticket.execution_plan || "").trim()
        ? "the execution plan is written but not approved"
        : "this task has no execution plan yet";
    } else if (
      !ticket.commits.length &&
      !["confirmed", "skipped"].includes(ticket.local_review)
    ) {
      found = stageWithGate("local_review");
      reason =
        "the next gate ahead is the local review; commits and PRs are refused until the user confirms";
    }
  }
  const stage = found?.stage || null;
  const owner = found?.workflow || workflow;
  return {
    name: workflow.name,
    version: workflow.version,
    path: workflow.path,
    read: `pnpm vk workflow ${stage ? owner.name : workflow.name}`,
    reason,
    stage: stage
      ? {
          key: stage.key,
          title: stage.title,
          gate: stage.gate,
          workflow: owner.name,
          instructions: stage.instructions,
        }
      : null,
  };
}

function ticketWithGuidance(db, id) {
  const ticket = requireTicket(db, id);
  return { ...ticket, workflow: ticketGuidance(ticket) };
}

function requireTicket(db, id) {
  const ticket = db
    .prepare("SELECT * FROM tickets WHERE id = ?")
    .get(Number(id));
  if (!ticket) fail(`ticket not found: ${id}`);
  const full = boolRow(ticket);
  full.parent = full.parent_id
    ? boolRow(
        db
          .prepare(
            "SELECT id, parent_id, title, type, kind, status, user_reviewed FROM tickets WHERE id = ?",
          )
          .get(full.parent_id),
      )
    : null;
  full.children = db
    .prepare(
      "SELECT id, parent_id, title, type, kind, status, user_reviewed FROM tickets WHERE parent_id = ? ORDER BY type, id",
    )
    .all(full.id)
    .map(boolRow);
  full.revisions = db
    .prepare("SELECT * FROM ticket_revisions WHERE ticket_id = ? ORDER BY id")
    .all(full.id);
  full.commits = db
    .prepare("SELECT * FROM ticket_commits WHERE ticket_id = ? ORDER BY id")
    .all(full.id);
  full.plan_steps = db
    .prepare(
      "SELECT id, position, title, status, detail, updated_at FROM ticket_plan_steps WHERE ticket_id = ? ORDER BY position",
    )
    .all(full.id);
  full.events = db
    .prepare("SELECT * FROM ticket_events WHERE ticket_id = ? ORDER BY id")
    .all(full.id)
    .map((event) => ({ ...event, payload: JSON.parse(event.payload || "{}") }));
  return full;
}

function listTickets(db) {
  return db
    .prepare("SELECT * FROM tickets ORDER BY updated_at DESC, id DESC")
    .all()
    .map(boolRow);
}

function normalizeLimit(value, fallback = 10, max = 50) {
  if (value === undefined || value === null || value === "") return fallback;
  const limit = Number(value);
  if (!Number.isInteger(limit) || limit <= 0) fail(`invalid limit: ${value}`);
  return Math.min(limit, max);
}

function parentTypesFor(type) {
  const ticketType = normalizeType(type);
  if (ticketType === "group") return [];
  if (ticketType === "feature") return ["group"];
  if (ticketType === "task") return ["group", "feature"];
  return [];
}

function textTokens(value) {
  return String(value || "")
    .toLowerCase()
    .split(/[^a-z0-9_]+/u)
    .filter((token) => token.length >= 2);
}

function uniqueTokens(value) {
  return [...new Set(textTokens(value))];
}

const SEARCH_FIELDS = [
  ["title", 8],
  ["source_id", 7],
  ["source_url", 4],
  ["source_type", 3],
  ["specification", 3],
  ["raw_requirement", 3],
  ["source_snapshot", 3],
  ["source_evidence", 3],
  ["open_questions", 3],
  ["user_comments", 2],
  ["execution_plan", 2],
  ["action_items", 1],
  ["branch", 1],
];

function fieldScore(value, tokens, exactQuery, weight, tokenWeights) {
  const text = String(value || "").toLowerCase();
  if (!text) return { score: 0, matched: false };
  let score = exactQuery && text.includes(exactQuery) ? weight * 4 : 0;
  let matched = score > 0;
  for (const token of tokens) {
    if (text.includes(token)) {
      score += weight * (tokenWeights[token] || 1);
      matched = true;
    }
  }
  return { score, matched };
}

function searchableText(ticket) {
  return SEARCH_FIELDS.map(([name]) => String(ticket[name] || ""))
    .join("\n")
    .toLowerCase();
}

// Rare query tokens count more than words shared by most tickets (e.g. "email", "review").
function tokenWeights(rows, tokens) {
  const texts = rows.map(searchableText);
  const total = texts.length || 1;
  return Object.fromEntries(
    tokens.map((token) => {
      const df = texts.filter((text) => text.includes(token)).length;
      return [token, Math.log((total + 1) / (df + 1)) + 1];
    }),
  );
}

function summarizeTicket(row) {
  if (!row) return null;
  return boolRow({
    id: row.id,
    parent_id: row.parent_id,
    title: row.title,
    type: row.type,
    kind: row.kind,
    status: row.status,
    user_reviewed: row.user_reviewed,
    source_type: row.source_type,
    source_id: row.source_id,
    source_url: row.source_url,
    updated_at: row.updated_at,
  });
}

function suggestParent(results, parentFor) {
  if (!parentFor || !results.length) return null;
  const [top, second] = results;
  const ratio = second ? top.score / second.score : Infinity;
  const strongMatch = ["title", "source_id", "id", "children"].some((field) =>
    top.matched_fields.includes(field),
  );
  const confidence =
    ratio >= 1.6 && strongMatch ? "high" : ratio > 1 ? "medium" : "low";
  const reasons = [`matched ${top.matched_fields.join(", ")}`];
  if (top.related_children.length) {
    reasons.push(
      `existing child tickets match: ${top.related_children.map((child) => `#${child.ticket_id}`).join(", ")}`,
    );
  }
  if (second) reasons.push(`score ${top.score} vs next ${second.score}`);
  if (top.ticket.type === "feature")
    reasons.push("feature parents are preferred for tasks");
  return {
    ticket_id: top.ticket.id,
    type: top.ticket.type,
    title: top.ticket.title,
    confidence,
    reason: reasons.join("; "),
    candidates: results.slice(0, 3).map((result) => ({
      ticket_id: result.ticket.id,
      type: result.ticket.type,
      title: result.ticket.title,
      score: result.score,
    })),
    next_step:
      confidence === "high"
        ? "State the suggested parent to the user and link it unless the user objects."
        : "Ask the user to confirm the parent from the candidates before linking.",
  };
}

function smartSearch(db, args) {
  const query = readValue(args.query || args._[1] || "").trim();
  if (!query) fail("smart-search requires <query> or --query <text|@file>");
  const limit = normalizeLimit(args.limit);
  const exactQuery = query.toLowerCase();
  const tokens = uniqueTokens(query);
  const parentFor = args.parent_for ? normalizeType(args.parent_for) : null;
  const allowedParentTypes = parentFor ? parentTypesFor(parentFor) : null;
  if (parentFor && allowedParentTypes.length === 0)
    fail(`${parentFor} tickets cannot have a parent`);
  if (args.status && !STATUSES.includes(args.status)) {
    fail(
      `invalid status: ${args.status}. Expected one of: ${STATUSES.join(", ")}`,
    );
  }
  const kindFilter = normalizeKind(args.kind);

  const rows = listTickets(db);
  const weights = tokenWeights(rows, tokens);
  const scoreTicket = (ticket) => {
    let score = 0;
    const matched_fields = [];
    for (const [name, weight] of SEARCH_FIELDS) {
      const result = fieldScore(
        ticket[name],
        tokens,
        exactQuery,
        weight,
        weights,
      );
      score += result.score;
      if (result.matched) matched_fields.push(name);
    }
    if (String(ticket.id) === query || `vk-${ticket.id}` === exactQuery) {
      score += 100;
      matched_fields.push("id");
    }
    const titleText = String(ticket.title || "").toLowerCase();
    const titleCoverage = tokens.length
      ? tokens.filter((token) => titleText.includes(token)).length /
        tokens.length
      : 0;
    if (titleCoverage === 1 && tokens.length > 1) score += 8;
    return { score, matched_fields };
  };
  const allScores = new Map(
    rows.map((ticket) => [ticket.id, scoreTicket(ticket)]),
  );

  const entries = rows
    .filter((ticket) => {
      if (args.type && ticket.type !== normalizeType(args.type)) return false;
      if (kindFilter && ticket.kind !== kindFilter) return false;
      if (args.status && ticket.status !== args.status) return false;
      if (allowedParentTypes && !allowedParentTypes.includes(ticket.type))
        return false;
      return true;
    })
    .map((ticket) => ({
      ticket,
      ...allScores.get(ticket.id),
      related_children: [],
    }));

  if (allowedParentTypes) {
    // A strongly matching existing child (e.g. a task with the same source id) is evidence for its parent.
    const byId = new Map(entries.map((entry) => [entry.ticket.id, entry]));
    for (const ticket of rows) {
      if (byId.has(ticket.id) || !ticket.parent_id) continue;
      const own = allScores.get(ticket.id);
      const parentEntry = byId.get(ticket.parent_id);
      if (!parentEntry || !own || own.score <= 0) continue;
      parentEntry.score += own.score * 0.6;
      parentEntry.related_children.push({
        ticket_id: ticket.id,
        type: ticket.type,
        title: ticket.title,
        score: Math.round(own.score),
      });
      if (!parentEntry.matched_fields.includes("children"))
        parentEntry.matched_fields.push("children");
    }
  }

  const scored = entries
    .map((entry) => {
      let { score } = entry;
      if (parentFor === "task" && entry.ticket.type === "feature")
        score *= 1.15;
      if (entry.ticket.status === "cancelled") score *= 0.5;
      return { ...entry, score: Math.round(score) };
    })
    .filter((result) => result.score > 0)
    .sort(
      (a, b) =>
        b.score - a.score ||
        new Date(b.ticket.updated_at) - new Date(a.ticket.updated_at) ||
        b.ticket.id - a.ticket.id,
    )
    .slice(0, limit);

  const results = scored.map(
    ({ ticket, score, matched_fields, related_children }) => {
      const parent = ticket.parent_id
        ? db.prepare("SELECT * FROM tickets WHERE id = ?").get(ticket.parent_id)
        : null;
      const children = db
        .prepare(
          "SELECT id, parent_id, title, type, kind, status, user_reviewed, source_type, source_id, source_url, updated_at FROM tickets WHERE parent_id = ? ORDER BY type, id",
        )
        .all(ticket.id);
      return {
        score,
        matched_fields,
        related_children: related_children
          .sort((a, b) => b.score - a.score)
          .slice(0, 3),
        ticket: summarizeTicket(ticket),
        parent: summarizeTicket(parent),
        children: children.map(summarizeTicket),
      };
    },
  );

  return {
    query,
    kind_detection: detectKind({ title: query }),
    parent_for: parentFor,
    parent_suggestion: suggestParent(results, parentFor),
    results,
  };
}

function createTicket(db, args) {
  if (!args.title) fail("create requires --title");
  const stamp = now();
  const git = currentGit();
  const type = normalizeType(args.type);
  const parentId = validateParent(db, normalizeParentId(args.parent_id), type);
  const rawRequirement = readValue(args.raw_requirement);
  const specification = readValue(args.specification);
  const executionPlan = readValue(args.execution_plan);
  const sourceSnapshot = readValue(args.source_snapshot);
  const sourceEvidence = normalizeSourceEvidence(args.source_evidence) || [];
  const workflowName = args.workflow
    ? loadWorkflow(args.workflow).name
    : type === "task"
      ? listWorkflows().default_workflow
      : null;
  let kind = normalizeKind(args.kind);
  let kindSource = kind ? "explicit" : null;
  let kindDetection = null;
  if (!kind && type === "task") {
    kindDetection = detectKind({
      title: args.title,
      body: [rawRequirement, specification, sourceSnapshot].join("\n"),
    });
    if (kindDetection.kind) {
      kind = kindDetection.kind;
      kindSource = "detected";
    }
  }
  const result = db
    .prepare(
      `
    INSERT INTO tickets (
      parent_id, title, raw_requirement, specification, execution_plan, source_type,
      source_id, source_url, source_snapshot, source_evidence, branch, base_commit, type, kind,
      head_commit, pr_url, pr_number, pr_status, pipeline_status, pipeline_url,
      action_items, user_comments, open_questions, workflow_name, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `,
    )
    .run(
      parentId,
      args.title,
      rawRequirement,
      specification,
      executionPlan,
      args.source_type || null,
      args.source_id || null,
      args.source_url || null,
      sourceSnapshot,
      JSON.stringify(sourceEvidence),
      args.branch || git.branch,
      args.base_commit || git.head_commit,
      type,
      kind,
      args.head_commit || git.head_commit,
      args.pr_url || null,
      args.pr_number || null,
      args.pr_status || null,
      args.pipeline_status || null,
      args.pipeline_url || null,
      readValue(args.action_items),
      readValue(args.user_comments),
      readValue(args.open_questions),
      workflowName,
      stamp,
      stamp,
    );
  const ticketId = Number(result.lastInsertRowid);
  if (specification) revision(db, ticketId, "specification", specification);
  if (executionPlan) revision(db, ticketId, "execution_plan", executionPlan);
  if (executionPlan) syncPlanSteps(db, ticketId, executionPlan);
  if (executionPlan) reportPlanLint({ type, specification }, executionPlan);
  recordEvent(
    db,
    ticketId,
    "ticket.created",
    {
      title: args.title,
      type,
      parent_id: parentId,
      kind,
      kind_source: kindSource,
      kind_confidence: kindDetection?.confidence || null,
      description: eventDescription(args),
    },
    args.actor || "agent",
  );
  return requireTicket(db, ticketId);
}

function deleteTicket(db, id, args = {}) {
  const ticket = requireTicket(db, id);
  if (ticket.children.length && !args.cascade) {
    fail(
      `ticket ${ticket.id} has ${ticket.children.length} child ticket(s); re-link them first or pass --cascade to delete the whole subtree`,
    );
  }
  const deleted = [];
  const remove = (current) => {
    for (const child of current.children) remove(requireTicket(db, child.id));
    recordEvent(
      db,
      current.id,
      "ticket.deleted",
      {
        title: current.title,
        type: current.type,
        kind: current.kind,
        status: current.status,
        parent_id: current.parent_id,
        children_deleted: current.children.length,
        description: eventDescription(args),
      },
      args.actor || "agent",
    );
    db.prepare("DELETE FROM ticket_revisions WHERE ticket_id = ?").run(
      current.id,
    );
    db.prepare("DELETE FROM ticket_commits WHERE ticket_id = ?").run(
      current.id,
    );
    db.prepare("DELETE FROM ticket_plan_steps WHERE ticket_id = ?").run(
      current.id,
    );
    db.prepare("DELETE FROM tickets WHERE id = ?").run(current.id);
    deleted.push(summarizeTicket(current));
  };
  // Events stay as the audit trail for deleted tickets, so bypass the cascade FK only for this removal.
  db.exec("PRAGMA foreign_keys = OFF");
  try {
    remove(ticket);
  } finally {
    db.exec("PRAGMA foreign_keys = ON");
  }
  return { deleted: true, ticket_id: ticket.id, deleted_tickets: deleted };
}

function updateTicket(db, id, args) {
  const ticket = requireTicket(db, id);
  const fields = {};
  for (const key of [
    "title",
    "raw_requirement",
    "source_type",
    "source_id",
    "source_url",
    "source_snapshot",
    "branch",
    "base_commit",
    "head_commit",
    "pr_url",
    "pr_number",
    "pr_status",
    "pipeline_status",
    "pipeline_url",
    "action_items",
    "user_comments",
    "open_questions",
  ]) {
    if (args[key] !== undefined)
      fields[key] =
        key.endsWith("snapshot") ||
        [
          "raw_requirement",
          "action_items",
          "user_comments",
          "open_questions",
        ].includes(key)
          ? readValue(args[key])
          : args[key];
  }
  if (args.source_evidence !== undefined)
    fields.source_evidence = JSON.stringify(
      normalizeSourceEvidence(args.source_evidence),
    );
  if (args.progress_percent !== undefined)
    fields.progress_percent = normalizeProgress(args.progress_percent);
  if (args.kind !== undefined) fields.kind = normalizeKind(args.kind);
  const nextType =
    args.type !== undefined ? normalizeType(args.type) : ticket.type;
  if (args.type !== undefined) fields.type = nextType;
  if (args.parent_id !== undefined)
    fields.parent_id = validateParent(
      db,
      normalizeParentId(args.parent_id),
      nextType,
      id,
    );
  if (args.specification !== undefined)
    fields.specification = readValue(args.specification);
  if (args.execution_plan !== undefined)
    fields.execution_plan = readValue(args.execution_plan);

  const specChanged =
    fields.specification !== undefined &&
    fields.specification !== ticket.specification;
  const planChanged =
    fields.execution_plan !== undefined &&
    fields.execution_plan !== ticket.execution_plan;
  if (specChanged || planChanged) {
    fields.user_reviewed = 0;
    fields.approved_revision_id = null;
    // Changing what the task is supposed to do means the next commit carries work nobody has reviewed, so the gate
    // re-arms even after earlier commits. A finished ticket is only bookkeeping, so leave it alone.
    if (
      !["closed", "cancelled"].includes(ticket.status) &&
      ticket.local_review !== "pending"
    )
      fields.local_review = "pending";
  }
  if (Object.keys(fields).length === 0) return ticket;

  fields.updated_at = now();
  const names = Object.keys(fields);
  db.prepare(
    `UPDATE tickets SET ${names.map((name) => `${name} = ?`).join(", ")} WHERE id = ?`,
  ).run(...names.map((name) => fields[name]), Number(id));
  if ((specChanged || planChanged) && ticket.user_reviewed) {
    recordEvent(db, Number(id), "ticket.approval_invalidated", {
      reason: "spec_or_plan_changed",
    });
  }
  if (specChanged) {
    revision(db, Number(id), "specification", fields.specification);
    recordEvent(db, Number(id), "ticket.spec_updated");
  }
  if (planChanged) {
    revision(db, Number(id), "execution_plan", fields.execution_plan);
    syncPlanSteps(db, Number(id), fields.execution_plan);
    // The step count moved, so a percent derived from the old checklist no longer means anything.
    const counts = db
      .prepare(
        "SELECT COUNT(*) AS total, SUM(CASE WHEN status = 'completed' THEN 1 ELSE 0 END) AS completed FROM ticket_plan_steps WHERE ticket_id = ?",
      )
      .get(Number(id));
    if (Number(counts.total)) {
      db.prepare("UPDATE tickets SET progress_percent = ? WHERE id = ?").run(
        Math.round(
          (Number(counts.completed || 0) / Number(counts.total)) * 100,
        ),
        Number(id),
      );
    }
    recordEvent(db, Number(id), "ticket.plan_updated");
    reportPlanLint(
      {
        type: nextType,
        specification: fields.specification ?? ticket.specification,
      },
      fields.execution_plan,
    );
  }
  const metadataChanged = names.filter(
    (name) =>
      ![
        "updated_at",
        "user_reviewed",
        "approved_revision_id",
        "specification",
        "execution_plan",
      ].includes(name),
  );
  if (metadataChanged.length) {
    recordEvent(db, Number(id), "ticket.updated", { fields: metadataChanged });
  }
  return requireTicket(db, id);
}

function appendEntry(existing, actor, content) {
  const entry = [`### ${actor} - ${now()}`, "", content.trim()].join("\n");
  return [String(existing || "").trim(), entry].filter(Boolean).join("\n\n");
}

function commentTicket(db, id, args) {
  const ticket = requireTicket(db, id);
  const comment = readValue(args.comment || args.description || "").trim();
  if (!comment) fail("comment requires --comment <text|@file>");
  const actor = args.actor || "user";
  const userComments = appendEntry(ticket.user_comments, actor, comment);
  db.prepare(
    "UPDATE tickets SET user_comments = ?, updated_at = ? WHERE id = ?",
  ).run(userComments, now(), Number(id));
  recordEvent(db, Number(id), "ticket.user_commented", { comment }, actor);
  return requireTicket(db, id);
}

const CODE_EVIDENCE_PATTERNS = [
  [/`[^`]+`/, "inline code"],
  [
    /\b[\w@./-]+\.(?:tsx?|jsx?|mjs|cjs|py|java|kt|go|rs|rb|php|cs|sql|css|scss|json|ya?ml|toml|env|sh)\b/i,
    "file path",
  ],
  [
    /\b(?:src|lib|app|apps|packages|components|services|modules|controllers|migrations|node_modules)\/[\w./-]+/,
    "source path",
  ],
  [/\b\w+\.\w+\([^)]*\)/, "method call"],
  [/\b\w+_\w+\(/, "function call"],
  [/\bat\s+\S+\s+\([^)]*:\d+:\d+\)/, "stack trace"],
  [
    /\b(?:TypeError|ReferenceError|NullPointerException|Exception|Traceback)\b/,
    "exception",
  ],
  [
    /\b(?:SELECT|INSERT INTO|UPDATE\s+\w+\s+SET|DELETE FROM|ALTER TABLE|CREATE TABLE)\b/,
    "SQL",
  ],
  [/\b(?:GET|POST|PUT|PATCH|DELETE)\s+\/\S+/, "HTTP endpoint"],
  [/#L\d+/, "line reference"],
  [/\b[0-9a-f]{7,40}\b(?=.*\b(?:commit|sha|hash)\b)/i, "commit hash"],
  [
    /\b(?:useState|useEffect|props|middleware|repository|controller|resolver|DTO|ORM|API key|env var|environment variable)\b/,
    "implementation term",
  ],
];
const SECRET_PATTERNS = [
  [
    /\b(?:password|passwd|secret|token|api[_-]?key)\s*[:=]\s*\S+/i,
    "credential value",
  ],
  [/\b(?:ghp|gho|ghu|ghs|github_pat)_[A-Za-z0-9_]{20,}/, "GitHub token"],
  [/\bAKIA[0-9A-Z]{16}\b/, "AWS access key"],
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----/, "private key"],
  [/\beyJ[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{10,}/, "JWT"],
];

function questionLines(text) {
  return (
    String(text || "")
      .split("\n")
      // An indented bullet under a question is one of its answer options, not another question to lint.
      .map((line, index) => ({
        line: line.trim(),
        indented: /^\s+\S/.test(line),
        index: index + 1,
      }))
      .filter((item) => item.line)
  );
}

// Returns { errors, warnings } describing whether the text fits the category's content rules.
function lintQuestions(category, text) {
  const spec = QUESTION_CATEGORIES[category];
  const errors = [];
  const warnings = [];
  const lines = questionLines(text);
  if (!lines.length) errors.push("no question text");
  for (const { line, index } of lines) {
    for (const [pattern, label] of SECRET_PATTERNS) {
      if (pattern.test(line))
        errors.push(
          `line ${index}: contains a ${label}; never put secrets in a question`,
        );
    }
  }
  const evidence = [];
  for (const { line, index } of lines) {
    for (const [pattern, label] of CODE_EVIDENCE_PATTERNS) {
      const match = line.match(pattern);
      if (
        match &&
        !evidence.some(
          (item) =>
            item.index === index && item.snippet === match[0].slice(0, 60),
        )
      ) {
        evidence.push({ index, label, snippet: match[0].slice(0, 60) });
      }
    }
  }
  if (spec.code === "forbidden" && evidence.length) {
    for (const item of evidence) {
      errors.push(
        `line ${item.index}: ${item.label} "${item.snippet}" does not belong in a ${category} question for ${spec.audience}; rewrite it in product language or move it to a technical question`,
      );
    }
  }
  if (spec.code === "required" && !evidence.length) {
    warnings.push(
      `technical questions should cite evidence (file path, symbol, log, endpoint, or data shape) so ${spec.audience} can answer without re-investigating`,
    );
  }
  const bullets = lines.filter(
    (item) => !item.indented && /^[-*]\s+|^\d+[.)]\s+/.test(item.line),
  );
  for (const { line, index } of bullets) {
    if (!/\?\s*$/.test(line))
      warnings.push(
        `line ${index}: does not end with a question mark; state the decision you need as a question`,
      );
  }
  if (!bullets.length && lines.length)
    warnings.push(
      "write each question as its own list item so answers can be matched to questions",
    );
  return { errors, warnings };
}

function parseQuestionSections(markdown) {
  const sections = {};
  let current = null;
  const legacy = [];
  for (const line of String(markdown || "").split("\n")) {
    const heading = line.match(/^## (\w+)/);
    const key = heading ? heading[1].toLowerCase() : null;
    if (key && QUESTION_CATEGORIES[key]) {
      current = key;
      sections[current] = [];
      continue;
    }
    if (current) sections[current].push(line);
    else if (line.trim()) legacy.push(line);
  }
  for (const key of Object.keys(sections))
    sections[key] = sections[key].join("\n").trim();
  return { sections, legacy: legacy.join("\n").trim() };
}

function renderQuestionSections(sections, legacy = "") {
  const parts = [];
  for (const key of Object.keys(QUESTION_CATEGORIES)) {
    if (!sections[key]) continue;
    const spec = QUESTION_CATEGORIES[key];
    parts.push(`## ${spec.label} — for ${spec.audience}\n\n${sections[key]}`);
  }
  if (legacy)
    parts.push(`## Unclassified — reclassify with --category\n\n${legacy}`);
  return parts.join("\n\n");
}

/**
 * Questions given as data rather than as markdown. An agent that already knows the choices should say so, because a
 * question with named options can be answered with one click instead of a sentence, and guessing them from prose later
 * is a heuristic nobody should depend on.
 */
function renderQuestionItems(items) {
  if (!Array.isArray(items) || !items.length) return "";
  const lines = [];
  for (const entry of items) {
    const text = String(
      (typeof entry === "string" ? entry : entry?.question) || "",
    )
      .replace(/[\r\n]+/g, " ")
      .trim();
    if (!text) continue;
    lines.push(`- ${text}`);
    const options = Array.isArray(entry?.options) ? entry.options : [];
    for (const option of options.slice(0, 6)) {
      const label = String(
        typeof option === "string"
          ? option
          : option?.label || option?.value || "",
      )
        .replace(/[\r\n]+/g, " ")
        .trim();
      if (label) lines.push(`  - ${label}`);
    }
  }
  return lines.join("\n");
}

function questionItems(section) {
  const lines = String(section || "").split("\n");
  const items = [];
  for (let index = 0; index < lines.length; index += 1) {
    const match = lines[index].match(/^([-*]|\d+[.)])\s+(.+?)\s*$/);
    if (!match) continue;
    const text = match[2].replace(/^\[[ xX]\]\s+/, "").trim();
    const next = lines
      .slice(index + 1)
      .findIndex((line) => /^([-*]|\d+[.)])\s+/.test(line));
    const end = next === -1 ? lines.length : index + 1 + next;
    const answered = lines
      .slice(index + 1, end)
      .some((line) => /^\s+>\s+\*\*Answer(?: \([^)]*\))?:\*\*/i.test(line));
    items.push({ index, end, text, answered });
  }
  return { lines, items };
}

function answerQuestion(db, ticket, parsed, category, args) {
  if (!QUESTION_CATEGORIES[category])
    fail(
      `unknown question category: ${category}. Expected one of: ${Object.keys(QUESTION_CATEGORIES).join(", ")}`,
    );
  const section = parsed.sections[category];
  if (!section) fail(`ticket ${ticket.id} has no ${category} questions`);
  const answer = readValue(args.answer).trim();
  if (!answer) fail("answer requires --answer <text|@file>");
  for (const [pattern, label] of SECRET_PATTERNS) {
    if (pattern.test(answer))
      fail(`answer contains a ${label}; never put secrets in a ticket answer`);
  }

  const selector = String(args.question || "").trim();
  if (!selector) fail("answer requires --question <number|exact text>");
  const { lines, items } = questionItems(section);
  if (!items.length)
    fail(
      `the ${category} section has no top-level list questions; rewrite each question as its own list item before answering`,
    );
  const position = Number(selector);
  const normalizedSelector = selector
    .replace(/^([-*]|\d+[.)])\s+/, "")
    .replace(/^\[[ xX]\]\s+/, "")
    .trim();
  const matches =
    Number.isInteger(position) && position > 0
      ? items[position - 1]
        ? [items[position - 1]]
        : []
      : items.filter((item) => item.text === normalizedSelector);
  if (!matches.length)
    fail(
      `question not found in ${category}: ${selector}. Use a 1-based question number or its exact text`,
    );
  if (matches.length > 1)
    fail(
      `more than one ${category} question matches "${selector}"; use its 1-based number`,
    );
  const item = matches[0];
  if (item.answered)
    fail(
      `question ${items.indexOf(item) + 1} in ${category} already has an inline answer`,
    );

  const actor =
    String(args.actor || "user")
      .replace(/[\r\n]+/g, " ")
      .replace(/[()[\]*_`<>]/g, "")
      .trim() || "user";
  const answerLines = answer.split(/\r?\n/);
  const inline = [
    `  > **Answer (${actor}):**${answerLines[0] ? ` ${answerLines[0]}` : ""}`,
    ...answerLines.slice(1).map((line) => `  > ${line}`),
  ];
  lines.splice(item.index + 1, 0, ...inline);
  parsed.sections[category] = lines.join("\n").trim();
  const rendered = renderQuestionSections(parsed.sections, parsed.legacy);
  const remaining = questionItems(parsed.sections[category]).items.filter(
    (question) => !question.answered,
  ).length;
  db.prepare(
    "UPDATE tickets SET open_questions = ?, updated_at = ? WHERE id = ?",
  ).run(rendered, now(), Number(ticket.id));
  recordEvent(
    db,
    Number(ticket.id),
    "ticket.question_answered",
    {
      category,
      audience: QUESTION_CATEGORIES[category].audience,
      question_index: items.indexOf(item) + 1,
      question: item.text,
      answer,
      remaining,
      all_answered: remaining === 0,
      description: eventDescription(args),
    },
    actor,
  );
  return requireTicket(db, ticket.id);
}

function setOpenQuestions(db, id, args) {
  const ticket = requireTicket(db, id);
  const parsed = parseQuestionSections(ticket.open_questions);
  const category = args.category ? String(args.category).toLowerCase() : "";
  if (args.answer !== undefined)
    return answerQuestion(db, ticket, parsed, category, args);
  if (args.clear) {
    if (category && !QUESTION_CATEGORIES[category])
      fail(`unknown question category: ${category}`);
    if (category) delete parsed.sections[category];
    const remaining = category
      ? renderQuestionSections(parsed.sections, parsed.legacy)
      : "";
    db.prepare(
      "UPDATE tickets SET open_questions = ?, updated_at = ? WHERE id = ?",
    ).run(remaining, now(), Number(id));
    recordEvent(
      db,
      Number(id),
      "ticket.questions_cleared",
      { category: category || "all", description: eventDescription(args) },
      args.actor || "agent",
    );
    return requireTicket(db, id);
  }
  const questions = (
    readValue(args.questions || args.open_questions || "") ||
    renderQuestionItems(args.items)
  ).trim();
  if (!questions) fail("questions requires --questions <text|@file>");
  if (!category) {
    fail(
      `questions requires --category <${Object.keys(QUESTION_CATEGORIES).join("|")}>. Classify each question by who must answer it: ` +
        Object.entries(QUESTION_CATEGORIES)
          .map(([key, spec]) => `${key} → ${spec.audience} (${spec.about})`)
          .join("; "),
    );
  }
  if (!QUESTION_CATEGORIES[category])
    fail(
      `unknown question category: ${category}. Expected one of: ${Object.keys(QUESTION_CATEGORIES).join(", ")}`,
    );
  const spec = QUESTION_CATEGORIES[category];
  const lint = lintQuestions(category, questions);
  if (lint.errors.length) {
    fail(
      `questions for ${category} (${spec.audience}) rejected:\n- ${lint.errors.join("\n- ")}`,
    );
  }
  if (args.dry_run) {
    return {
      ticket_id: Number(id),
      category,
      audience: spec.audience,
      ok: true,
      warnings: lint.warnings,
      questions,
    };
  }
  parsed.sections[category] = questions;
  const rendered = renderQuestionSections(parsed.sections, parsed.legacy);
  db.prepare(
    "UPDATE tickets SET status = 'hold', open_questions = ?, updated_at = ? WHERE id = ?",
  ).run(rendered, now(), Number(id));
  recordEvent(db, Number(id), "ticket.questions_opened", {
    from: ticket.status,
    to: "hold",
    category,
    audience: spec.audience,
    count:
      questionLines(questions).filter((item) =>
        /^[-*]\s+|^\d+[.)]\s+/.test(item.line),
      ).length || questionLines(questions).length,
    warnings: lint.warnings,
    questions,
    description: eventDescription(args),
  });
  if (lint.warnings.length && !args.json)
    console.error(
      `questions recorded with warnings:\n- ${lint.warnings.join("\n- ")}`,
    );
  return requireTicket(db, id);
}

function eventDescription(args = {}) {
  return readValue(args.description || args.note || "");
}

function transition(
  db,
  id,
  to,
  eventType = "ticket.status_changed",
  args = {},
  extra = {},
) {
  const ticket = requireTicket(db, id);
  if (!STATUSES.includes(to))
    fail(`invalid status: ${to}. Expected one of: ${STATUSES.join(", ")}`);
  db.prepare("UPDATE tickets SET status = ?, updated_at = ? WHERE id = ?").run(
    to,
    now(),
    Number(id),
  );
  recordEvent(db, Number(id), eventType, {
    from: ticket.status,
    to,
    ...extra,
    description: eventDescription(args),
  });
  return requireTicket(db, id);
}

function moveTicket(db, id, to, args = {}) {
  return transition(db, id, to, "ticket.status_changed", args);
}

function approve(db, id, actor = "user", args = {}) {
  const ticket = requireTicket(db, id);
  if (ticket.type !== "task")
    fail("only task tickets can be approved for implementation");
  if (!ticket.execution_plan.trim())
    fail("cannot approve ticket without an execution plan");
  if (!ticket.plan_steps.length)
    fail(
      "execution plan must contain at least one Markdown checklist step (- [ ])",
    );
  const latestPlan = db
    .prepare(
      "SELECT id FROM ticket_revisions WHERE ticket_id = ? AND kind = 'execution_plan' ORDER BY id DESC LIMIT 1",
    )
    .get(Number(id));
  db.prepare(
    "UPDATE tickets SET user_reviewed = 1, approved_revision_id = ?, updated_at = ? WHERE id = ?",
  ).run(latestPlan?.id || null, now(), Number(id));
  recordEvent(
    db,
    Number(id),
    "ticket.approved",
    {
      approved_revision_id: latestPlan?.id || null,
      description: eventDescription(args),
    },
    actor,
  );
  return requireTicket(db, id);
}

function start(db, id, args = {}) {
  const ticket = requireTicket(db, id);
  if (ticket.type !== "task")
    fail("only task tickets can be started for implementation");
  const workflow = args.workflow
    ? loadWorkflow(args.workflow)
    : workflowForTicket(ticket);
  if (
    (workflow.effective_gates || workflow.gates).approval &&
    !ticket.user_reviewed
  ) {
    fail(
      "current execution plan is not approved; ask the user to review and approve it before implementation",
    );
  }
  // The task now follows this workflow; later CLI calls warn when the user changes it or a skill in the UI.
  stampWorkspace(db, id, workflow);
  return transition(
    db,
    id,
    "in_progress",
    "ticket.implementation_started",
    args,
    { workflow_name: workflow.name, workflow_version: workflow.version },
  );
}

function updateProgress(db, id, args) {
  const percent = normalizeProgress(args.percent ?? args.progress_percent);
  if (percent === null) fail("progress requires --percent <0-100>");
  db.prepare(
    "UPDATE tickets SET progress_percent = ?, updated_at = ? WHERE id = ?",
  ).run(percent, now(), Number(id));
  recordEvent(db, Number(id), "ticket.progress_updated", {
    percent,
    note: readValue(args.note || ""),
    description: eventDescription(args),
  });
  return requireTicket(db, id);
}

function progressLog(db, id, args) {
  requireTicket(db, id);
  const description = eventDescription(args);
  if (!description.trim())
    fail("progress-log requires --description <text|@file>");
  let percent = normalizeProgress(args.percent ?? args.progress_percent);
  const fields = { updated_at: now() };
  if (percent !== null) fields.progress_percent = percent;
  const names = Object.keys(fields);
  db.prepare(
    `UPDATE tickets SET ${names.map((name) => `${name} = ?`).join(", ")} WHERE id = ?`,
  ).run(...names.map((name) => fields[name]), Number(id));
  let stepStatus = null;
  let planStep = null;
  if (args.step_status !== undefined) {
    stepStatus = String(args.step_status);
    if (!STEP_STATUSES.includes(stepStatus))
      fail(
        `invalid step status: ${stepStatus}. Expected one of: ${STEP_STATUSES.join(", ")}`,
      );
    const selector = String(args.step || "").trim();
    if (!selector) fail("--step-status requires --step <name|number>");
    const numeric = Number(selector);
    planStep = Number.isInteger(numeric)
      ? db
          .prepare(
            "SELECT * FROM ticket_plan_steps WHERE ticket_id = ? AND position = ?",
          )
          .get(Number(id), numeric)
      : db
          .prepare(
            "SELECT * FROM ticket_plan_steps WHERE ticket_id = ? AND title = ?",
          )
          .get(Number(id), selector);
    if (!planStep) fail(`execution plan step not found: ${selector}`);
    db.prepare(
      "UPDATE ticket_plan_steps SET status = ?, detail = ?, updated_at = ? WHERE id = ?",
    ).run(stepStatus, description, now(), planStep.id);
    if (percent === null) {
      const counts = db
        .prepare(
          "SELECT COUNT(*) AS total, SUM(CASE WHEN status = 'completed' THEN 1 ELSE 0 END) AS completed FROM ticket_plan_steps WHERE ticket_id = ?",
        )
        .get(Number(id));
      percent = counts.total
        ? Math.round(
            (Number(counts.completed || 0) / Number(counts.total)) * 100,
          )
        : null;
      if (percent !== null)
        db.prepare("UPDATE tickets SET progress_percent = ? WHERE id = ?").run(
          percent,
          Number(id),
        );
    }
  }
  recordEvent(db, Number(id), "ticket.progress_logged", {
    description,
    step: planStep?.title || args.step || "",
    step_position: planStep?.position || null,
    step_status: stepStatus,
    percent,
  });
  return requireTicket(db, id);
}

// Mandatory local user review before commit/PR. Task tickets must reach local_review = confirmed (via the UI
// button or `local-review --status confirmed --actor user`) before commits or PR trace can be recorded.
function requireLocalReview(db, id, args, action) {
  const ticket = requireTicket(db, id);
  if (ticket.type !== "task") return ticket;
  if (ticket.local_review === "confirmed" || ticket.local_review === "skipped")
    return ticket;
  const flow = workflowForTicket(ticket);
  if (!(flow.effective_gates || flow.gates).local_review) return ticket;
  const reason =
    typeof args.skip_local_review === "string"
      ? readValue(args.skip_local_review).trim()
      : "";
  if (reason) {
    db.prepare(
      "UPDATE tickets SET local_review = 'skipped', updated_at = ? WHERE id = ?",
    ).run(now(), Number(id));
    recordEvent(
      db,
      Number(id),
      "ticket.local_review_skipped",
      { action, reason, description: reason },
      args.actor || "agent",
    );
    return requireTicket(db, id);
  }
  fail(
    `${action} requires a confirmed local review (current: ${ticket.local_review}). ` +
      `Request it with \`local-review ${id} --status requested --description "<changed files, verification result, local URL>"\`, ` +
      `stop, and wait for the user to confirm in the UI or with \`local-review ${id} --status confirmed --actor user\`. ` +
      `Pass --skip-local-review "<reason>" only when the user explicitly asked to skip it.`,
  );
}

function localReview(db, id, args) {
  const ticket = requireTicket(db, id);
  if (ticket.type !== "task") fail("local-review applies to task tickets only");
  const status = String(args.status || "");
  if (!["requested", "changes_requested", "confirmed"].includes(status)) {
    fail(
      `invalid local review status: ${status || "(none)"}. Expected requested, changes_requested, or confirmed`,
    );
  }
  const description = eventDescription(args);
  if (status === "requested" && !description.trim()) {
    fail(
      "local-review --status requested requires --description with the changed files, verification result, and how to review locally",
    );
  }
  const actor =
    args.actor ||
    (status === "confirmed" || status === "changes_requested"
      ? "user"
      : "agent");
  const fields = { local_review: status, updated_at: now() };
  if (status === "requested") fields.local_review_note = description;
  const names = Object.keys(fields);
  db.prepare(
    `UPDATE tickets SET ${names.map((name) => `${name} = ?`).join(", ")} WHERE id = ?`,
  ).run(...names.map((name) => fields[name]), Number(id));
  recordEvent(
    db,
    Number(id),
    `ticket.local_review_${status}`,
    { from: ticket.local_review, to: status, description },
    actor,
  );
  return requireTicket(db, id);
}

function addCommit(db, id, args) {
  if (!args.commit_hash) fail("add-commit requires --commit-hash");
  requireLocalReview(db, id, args, "add-commit");
  const git = currentGit();
  const url = args.url || commitWebUrl(git.remote_url, args.commit_hash);
  db.prepare(
    `
    INSERT INTO ticket_commits(ticket_id, commit_hash, parent_hash, branch, message, author, url, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `,
  ).run(
    Number(id),
    args.commit_hash,
    args.parent_hash || null,
    args.branch || git.branch,
    args.message || null,
    args.author || null,
    url,
    now(),
  );
  db.prepare(
    "UPDATE tickets SET head_commit = ?, updated_at = ? WHERE id = ?",
  ).run(args.commit_hash, now(), Number(id));
  recordEvent(db, Number(id), "ticket.commit_added", {
    commit_hash: args.commit_hash,
    url: url || "",
  });
  return requireTicket(db, id);
}

function updatePr(db, id, args) {
  requireLocalReview(db, id, args, "pr");
  const fields = {};
  for (const key of ["pr_url", "pr_number", "pr_status"]) {
    if (args[key] !== undefined) fields[key] = args[key] || null;
  }
  if (Object.keys(fields).length === 0)
    fail("pr requires at least one of --pr-url, --pr-number, or --pr-status");
  fields.updated_at = now();
  const names = Object.keys(fields);
  db.prepare(
    `UPDATE tickets SET ${names.map((name) => `${name} = ?`).join(", ")} WHERE id = ?`,
  ).run(...names.map((name) => fields[name]), Number(id));
  recordEvent(db, Number(id), "ticket.pr_updated", {
    pr_url: fields.pr_url,
    pr_number: fields.pr_number,
    pr_status: fields.pr_status,
    description: eventDescription(args),
  });
  return requireTicket(db, id);
}

function updatePipeline(db, id, args) {
  requireTicket(db, id);
  const fields = {};
  for (const key of ["pipeline_status", "pipeline_url"]) {
    if (args[key] !== undefined) fields[key] = args[key] || null;
  }
  if (Object.keys(fields).length === 0)
    fail("pipeline requires --pipeline-status or --pipeline-url");
  fields.updated_at = now();
  const names = Object.keys(fields);
  db.prepare(
    `UPDATE tickets SET ${names.map((name) => `${name} = ?`).join(", ")} WHERE id = ?`,
  ).run(...names.map((name) => fields[name]), Number(id));
  recordEvent(db, Number(id), "ticket.pipeline_updated", {
    pipeline_status: fields.pipeline_status,
    pipeline_url: fields.pipeline_url,
    description: eventDescription(args),
  });
  return requireTicket(db, id);
}

function actionLog(db, id, args) {
  requireTicket(db, id);
  const description = eventDescription(args);
  if (!description.trim())
    fail("action-log requires --description <text|@file>");
  db.prepare("UPDATE tickets SET updated_at = ? WHERE id = ?").run(
    now(),
    Number(id),
  );
  recordEvent(db, Number(id), "ticket.action_logged", {
    action_type: args.action_type || "",
    status: args.status || "",
    url: args.url || "",
    description,
  });
  return requireTicket(db, id);
}

function ticketEvents(db, id) {
  requireTicket(db, id);
  return db
    .prepare("SELECT * FROM ticket_events WHERE ticket_id = ? ORDER BY id")
    .all(Number(id))
    .map((event) => ({ ...event, payload: JSON.parse(event.payload || "{}") }));
}

const ACTIVITY_SELECT = `
  SELECT
    ticket_events.id,
    ticket_events.ticket_id,
    ticket_events.type,
    ticket_events.actor,
    ticket_events.payload,
    ticket_events.created_at,
    tickets.id AS existing_ticket_id,
    tickets.title AS ticket_title,
    tickets.type AS ticket_type,
    tickets.kind AS ticket_kind,
    tickets.status AS ticket_status
  FROM ticket_events
  LEFT JOIN tickets ON tickets.id = ticket_events.ticket_id
`;

function activityEvent(row) {
  const payload = JSON.parse(row.payload || "{}");
  const exists =
    row.existing_ticket_id !== null && row.existing_ticket_id !== undefined;
  return {
    id: row.id,
    ticket_id: row.ticket_id,
    type: row.type,
    actor: row.actor,
    payload,
    created_at: row.created_at,
    ticket_exists: exists,
    ticket_title: exists
      ? row.ticket_title
      : typeof payload.title === "string"
        ? payload.title
        : null,
    ticket_type: exists
      ? row.ticket_type
      : typeof payload.type === "string"
        ? payload.type
        : null,
    ticket_kind: exists
      ? row.ticket_kind
      : typeof payload.kind === "string"
        ? payload.kind
        : null,
    ticket_status: exists
      ? row.ticket_status
      : typeof payload.status === "string"
        ? payload.status
        : null,
  };
}

function normalizeCursor(value) {
  if (value === undefined || value === null || value === "") return null;
  const cursor = Number(value);
  if (!Number.isInteger(cursor) || cursor <= 0)
    fail(`invalid cursor: ${value}`);
  return cursor;
}

function listActivity(db, args = {}) {
  const limit = normalizeLimit(args.limit, 50, 200);
  const before = normalizeCursor(args.before);
  const rows = db
    .prepare(
      `${ACTIVITY_SELECT} WHERE (? IS NULL OR ticket_events.id < ?) ORDER BY ticket_events.id DESC LIMIT ?`,
    )
    .all(before, before, limit + 1);
  const hasMore = rows.length > limit;
  const events = rows.slice(0, limit).map(activityEvent);
  return {
    events,
    has_more: hasMore,
    next_cursor: hasMore ? events[events.length - 1].id : null,
  };
}

function activityAfter(db, afterId, limit = 200) {
  return db
    .prepare(
      `${ACTIVITY_SELECT} WHERE ticket_events.id > ? ORDER BY ticket_events.id ASC LIMIT ?`,
    )
    .all(Number(afterId), limit)
    .map(activityEvent);
}

// ---------------------------------------------------------------------------
// Skills: directories under .agents/skills. Frontmatter `name` and `description` are the whole contract; the setup
// script (and the link action below) symlink each skill into .claude/skills and .codex/skills so agents discover it.
// ---------------------------------------------------------------------------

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
      for (const match of text.matchAll(/\.\.\/skills\/([a-z0-9-]+)\//g))
        required.add(match[1]);
    } catch (error) {
      console.error(
        `[vibe-kanban] cannot read ${toPosix(relative(workspaceRoot, file.full))}: ${error.message}`,
      );
    }
  }
  if (!workflows.size) workflows.add(DEFAULT_WORKFLOW_NAME);
  return { workflows, required };
}

function unquote(value) {
  return String(value).replace(/^(["'])(.*)\1$/, "$2");
}

function parseFrontmatter(text) {
  const source = String(text || "");
  const match = source.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/);
  if (!match) return { data: {}, body: source, present: false };
  const data = {};
  let nested = null;
  for (const line of match[1].split(/\r?\n/)) {
    const top = line.match(/^([A-Za-z0-9_-]+):\s*(.*)$/);
    if (top) {
      const value = top[2].trim();
      if (value === "") {
        nested = top[1];
        data[nested] = {};
      } else {
        nested = null;
        data[top[1]] = unquote(value);
      }
      continue;
    }
    const child = nested ? line.match(/^\s+([A-Za-z0-9_-]+):\s*(.*)$/) : null;
    if (child) data[nested][child[1]] = unquote(child[2].trim());
  }
  return { data, body: source.slice(match[0].length), present: true };
}

function yamlScalar(value) {
  const text = String(value);
  return /[:#'"\n\\]|^[\s\-?&*!|>%@`{}[\],]|\s$/.test(text)
    ? JSON.stringify(text)
    : text;
}

function toPosix(path) {
  return path.split(sep).join("/");
}

function shortHash(value) {
  return createHash("sha1").update(value).digest("hex").slice(0, 10);
}

function readInstruction(name) {
  const config = INSTRUCTION_FILES[name];
  if (!config)
    fail(
      `unknown instruction document: ${name}. Expected one of: ${Object.keys(INSTRUCTION_FILES).join(", ")}`,
    );
  const path = join(workspaceRoot, config.file);
  const exists = existsSync(path);
  const content = exists ? readFileSync(path, "utf8") : "";
  const stat = exists ? statSync(path) : null;
  return {
    name,
    title: config.title,
    description: config.description,
    path: config.file,
    exists,
    content,
    hash: shortHash(content),
    updated_at: stat ? new Date(stat.mtimeMs).toISOString() : null,
  };
}

function listInstructions() {
  return {
    root: ".",
    instructions: Object.keys(INSTRUCTION_FILES).map(readInstruction),
  };
}

function saveInstruction(name, args = {}) {
  const current = readInstruction(name);
  if (typeof args.content !== "string")
    fail("instruction content must be a string");
  if (Buffer.byteLength(args.content) > INSTRUCTION_FILE_LIMIT)
    fail(`instruction file is larger than ${INSTRUCTION_FILE_LIMIT / 1024} KB`);
  if (
    args.expected_hash !== undefined &&
    String(args.expected_hash) !== current.hash
  ) {
    fail(
      `${current.path} changed on disk after you opened it; reload before saving`,
    );
  }
  writeFileSync(join(workspaceRoot, current.path), args.content);
  return readInstruction(name);
}

function walkFiles(dir, base = dir) {
  const files = [];
  for (const entry of readdirSync(dir, { withFileTypes: true }).sort((a, b) =>
    a.name.localeCompare(b.name),
  )) {
    if (entry.name.startsWith(".")) continue;
    const full = join(dir, entry.name);
    let stat;
    try {
      stat = statSync(full);
    } catch {
      continue;
    }
    if (stat.isDirectory()) {
      files.push(...walkFiles(full, base));
      continue;
    }
    if (!stat.isFile()) continue;
    files.push({
      path: toPosix(relative(base, full)),
      full,
      size: stat.size,
      mtime: stat.mtimeMs,
    });
  }
  return files;
}

function validateSkillName(name) {
  const value = String(name || "").trim();
  if (!SKILL_NAME_PATTERN.test(value))
    fail(
      `invalid skill name: ${name || "(empty)"}. Use lowercase letters, digits, and dashes`,
    );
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
    warnings.push(
      "SKILL.md has no frontmatter; agents need `name` and `description` to consider this skill",
    );
  if (present && !data.name) warnings.push("frontmatter is missing `name`");
  if (present && !data.description)
    warnings.push("frontmatter is missing `description`");
  if (data.name && data.name !== name)
    warnings.push(
      `frontmatter name "${data.name}" differs from the directory name "${name}"`,
    );
  const workflow =
    typeof data.workflow === "string" && data.workflow.trim()
      ? data.workflow.trim()
      : null;
  if (workflow && index && !index.workflows.has(workflow)) {
    warnings.push(
      `names the workflow "${workflow}", which does not exist; pick another one or clear it`,
    );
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
    title:
      (text.match(/^#\s+(.+)$/m) || [])[1]?.trim() ||
      (typeof data.name === "string" ? data.name : name),
    description: typeof data.description === "string" ? data.description : "",
    // The workflow this skill executes. Agents read it from the frontmatter; the UI sets it from the skill page.
    workflow,
    metadata:
      data.metadata && typeof data.metadata === "object" ? data.metadata : {},
    // Part of the flow when it runs a workflow or a stage hands off to it; otherwise an optional connector.
    role:
      index &&
      (index.required.has(name) || (workflow && index.workflows.has(workflow)))
        ? "core"
        : "plugin",
    files: files.map((file) => ({
      path: file.path,
      size: file.size,
      updated_at: new Date(file.mtime).toISOString(),
    })),
    links: skillLinks(name),
    updated_at: new Date(
      Math.max(...files.map((file) => file.mtime)),
    ).toISOString(),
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
  return join(workspaceRoot, ".vibe-kanban", "marketplace", id);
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
  if (step.startsWith("..") || isAbsolute(step))
    fail("that entry path is not inside the marketplace");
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
      `git ${args[0]} failed: ${String(
        result.stderr || result.error?.message || "unknown error",
      )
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
  if (!existsSync(root))
    fail(
      `no folder ${base} in this repository${base ? " on that branch" : ""}`,
    );
  // The folder may be the skill itself rather than a shelf of them, which is what a copied folder link usually is.
  if (existsSync(join(root, "SKILL.md"))) {
    const { data } = parseFrontmatter(
      readFileSync(join(root, "SKILL.md"), "utf8"),
    );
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
      if (
        !item.isDirectory() ||
        item.name.startsWith(".") ||
        item.name === "node_modules"
      )
        continue;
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
  if (files.length > MAX_SKILL_FILES)
    fail(`a skill may bring at most ${MAX_SKILL_FILES} files`);
  let total = 0;
  for (const file of files) {
    if (lstatSync(file.full).isSymbolicLink())
      fail(`refusing to install a symbolic link: ${file.path}`);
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
  if (!sources.some((source) => source.id === id))
    fail(`marketplace not found: ${id}`);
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
  if (!sources.length)
    fail(
      "no marketplace has been added yet: use `marketplace add --url <git repository>`",
    );
  const wanted = args.id
    ? sources.filter((source) => source.id === String(args.id))
    : sources;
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
    fail(
      args.id
        ? `marketplace not found: ${args.id}`
        : "name the marketplace with --id when more than one is added",
    );
  const entry = toPosix(String(args.entry || args._?.[1] || "").trim());
  if (!entry) fail("install requires --entry <path in the marketplace>");
  if (isAbsolute(entry)) fail("that entry path is not inside the marketplace");
  const { dir, commit } = syncMarketplace(source);
  const from = insideCheckout(dir, entry);
  if (!existsSync(join(from, "SKILL.md")))
    fail(`no skill at ${entry} in ${source.name}`);
  const { data } = parseFrontmatter(
    readFileSync(join(from, "SKILL.md"), "utf8"),
  );
  const name = validateSkillName(
    args.as || validSkillName(data.name) || entry.split("/").pop(),
  );
  const target = skillDir(name);
  const provenance = marketplaceProvenance(name);
  if (
    existsSync(target) &&
    !args.force &&
    !(provenance && provenance.source === source.id)
  ) {
    fail(
      `a skill named ${name} already exists here; pass --force to replace it`,
    );
  }
  const files = copySkillTree(from, target);
  writeFileSync(
    join(target, MARKETPLACE_FILE),
    `${JSON.stringify({ source: source.id, marketplace: source.name, url: source.url, entry, commit, installedAt: now() }, null, 2)}\n`,
  );
  recordWorkspaceRevision(
    db,
    "skills",
    name,
    "installed",
    `from ${source.name} (${entry})`,
  );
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

const MEMBER_ROLES = ["owner", "editor", "viewer"];
const INVITE_ROLES = ["editor", "viewer"];
// Enough contrast against both themes, and picked by hash so a person keeps the same colour everywhere.
const MEMBER_COLORS = [
  "violet",
  "emerald",
  "amber",
  "sky",
  "rose",
  "teal",
  "indigo",
  "orange",
];
const MAX_DISPLAY_NAME = 40;

function hashToken(token) {
  return createHash("sha256").update(String(token)).digest("hex");
}

function memberColor(id) {
  return MEMBER_COLORS[
    parseInt(shortHash(id).slice(0, 4), 16) % MEMBER_COLORS.length
  ];
}

function validateDisplayName(value) {
  const name = String(value || "")
    .trim()
    .replace(/\s+/g, " ");
  if (!name) fail("a display name is required");
  if (name.length > MAX_DISPLAY_NAME)
    fail(`a display name must not exceed ${MAX_DISPLAY_NAME} characters`);
  // A name is shown next to what a person did, so it must not be able to impersonate the interface itself.
  if (/[\u0000-\u001f<>]/.test(name))
    fail("a display name cannot contain control characters or angle brackets");
  return name;
}

const MEMBER_SCOPES = ["workspace", "ticket"];

/**
 * A ticket and everything under it. Access to a feature has to mean access to its tasks, or handing someone a piece
 * of work would hand them nothing they can actually open.
 */
function ticketScope(db, rootId) {
  const root = Number(rootId);
  if (!Number.isInteger(root) || root < 1) return new Set();
  const ids = new Set([root]);
  let frontier = [root];
  while (frontier.length) {
    const rows = db
      .prepare(
        `SELECT id FROM tickets WHERE parent_id IN (${frontier.map(() => "?").join(",")})`,
      )
      .all(...frontier);
    // The seen check is also what stops a parent cycle from looping forever.
    frontier = rows.map((row) => Number(row.id)).filter((id) => !ids.has(id));
    for (const id of frontier) ids.add(id);
  }
  return ids;
}

/** Which tickets a person may see: null when the answer is "all of them". */
function memberTicketScope(db, member) {
  const rootId = member?.scopeTicketId;
  if (!rootId) return null;
  return ticketScope(db, rootId);
}

/**
 * Pairing with another Vibe Kanban on somebody else's machine.
 *
 * Both sides stay whole: each keeps its own database, its own providers, its own agents, and can do everything it
 * could before. A pairing is a channel between two independent workspaces, not one of them becoming a client of
 * the other — so the secrets are symmetric, each side holds one for calling out and the hash of the one it expects
 * back, and either side can hang up without asking.
 */
const PEER_OFFLINE_MS = 90_000;

function peerRow(row) {
  if (!row) return null;
  const lastPong = row.last_pong_at || null;
  return {
    id: row.id,
    name: row.name,
    url: row.url,
    direction: row.direction,
    createdAt: row.created_at,
    lastPingAt: row.last_ping_at || null,
    lastPongAt: lastPong,
    revokedAt: row.revoked_at || null,
    // Silence is the only evidence either way, so it is what decides.
    online: Boolean(
      !row.revoked_at &&
      lastPong &&
      Date.parse(now()) - Date.parse(lastPong) < PEER_OFFLINE_MS,
    ),
  };
}

/**
 * A workspace's name on the network, independent of where it happens to be.
 *
 * An address ties an invitation to an IP and a port, which change when somebody moves desk, joins another wifi, or
 * starts on a different port. A code does not: it is derived from the workspace's own identity, announced in its
 * beacon, and resolved back to whatever address it is answering on today.
 *
 * The alphabet leaves out the characters people mistype for each other, because this gets read aloud.
 */
const CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

function workspaceCode(instanceId) {
  const digest = createHash("sha256").update(String(instanceId)).digest();
  let code = "";
  for (let index = 0; index < 8; index += 1)
    code += CODE_ALPHABET[digest[index] % CODE_ALPHABET.length];
  return code;
}

/** Splits `ABCD2345#secret` into the workspace it names and the secret it carries. */
function parseJoinCode(value) {
  const text = String(value || "").trim();
  const cut = text.lastIndexOf("#");
  if (cut < 1) return { code: null, url: null, token: text || null };
  const head = text.slice(0, cut).trim();
  const token = text.slice(cut + 1).trim();
  // Still accepts an address, because one that was already sent should not stop working.
  if (/^https?:\/\//i.test(head)) return { code: null, url: head, token };
  return { code: head.toUpperCase().replace(/[^A-Z0-9]/g, ""), url: null, token };
}

function newPeerSecret() {
  return randomBytes(32).toString("base64url");
}

function peerUrl(value) {
  const raw = String(value || "")
    .trim()
    .replace(/\/+$/, "");
  if (!raw) fail("a peer needs an address");
  let parsed;
  try {
    parsed = new URL(raw);
  } catch {
    fail("that is not a valid workspace address");
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:")
    fail("a workspace address must be http or https");
  return parsed.origin;
}

function listPeers(db, args = {}) {
  const rows = args.all
    ? db.prepare("SELECT * FROM workspace_peers ORDER BY created_at DESC").all()
    : db
        .prepare(
          "SELECT * FROM workspace_peers WHERE revoked_at IS NULL ORDER BY created_at DESC",
        )
        .all();
  return rows.map(peerRow);
}

function peerById(db, id) {
  return peerRow(
    db.prepare("SELECT * FROM workspace_peers WHERE id = ?").get(String(id)),
  );
}

/** The code one workspace mints for another to redeem. Single use: a pairing is between two machines. */
function createPeerInvite(db, args = {}) {
  const token = randomBytes(24).toString("base64url");
  const id = randomUUID();
  const createdAt = now();
  const ttl = parseDuration(args.expires || "1h");
  db.prepare(
    "INSERT INTO workspace_peer_invites(id, token_hash, label, created_at, expires_at) VALUES (?, ?, ?, ?, ?)",
  ).run(
    id,
    hashToken(token),
    String(args.label || "")
      .trim()
      .slice(0, 120),
    createdAt,
    ttl ? new Date(Date.parse(createdAt) + ttl).toISOString() : null,
  );
  // The address is included so the code is one thing to paste rather than two things to assemble.
  const selfUrl = setting(db, "workspace_self_url", "") || null;
  return {
    id,
    label: args.label || "",
    createdAt,
    token,
    selfUrl,
    code: selfUrl ? `${selfUrl}#${token}` : null,
  };
}

function listPeerInvites(db) {
  return db
    .prepare(
      "SELECT * FROM workspace_peer_invites ORDER BY created_at DESC LIMIT 50",
    )
    .all()
    .map((row) => ({
      id: row.id,
      label: row.label,
      createdAt: row.created_at,
      expiresAt: row.expires_at || null,
      usedAt: row.used_at || null,
      usedBy: row.used_by || null,
      revokedAt: row.revoked_at || null,
      active:
        !row.used_at &&
        !row.revoked_at &&
        !(row.expires_at && row.expires_at <= now()),
    }));
}

function revokePeerInvite(db, args) {
  const id = String(args.id || args._?.[1] || "").trim();
  const result = db
    .prepare(
      "UPDATE workspace_peer_invites SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL",
    )
    .run(now(), id);
  if (!result.changes) fail(`peer invite not found: ${id}`);
  return { revoked: true, id };
}

/**
 * The other half of the handshake, run on the workspace that minted the code. Takes the caller's address and the
 * secret it wants us to use, and hands back the one it should use for us.
 */
function acceptPeer(db, args = {}) {
  const token = String(args.token || "").trim();
  const row = token
    ? db
        .prepare("SELECT * FROM workspace_peer_invites WHERE token_hash = ?")
        .get(hashToken(token))
    : null;
  const usable =
    row &&
    !row.used_at &&
    !row.revoked_at &&
    !(row.expires_at && row.expires_at <= now());
  // One answer for every way a code can be no good, because which one it was is not theirs to learn.
  if (!usable) fail("that pairing code is not valid");

  const url = peerUrl(args.url);
  const theirToken = String(args.callbackToken || "").trim();
  if (theirToken.length < 20) fail("a peer must supply a callback secret");
  const name = String(args.name || "Vibe Kanban")
    .replace(/[\u0000-\u001f<>]/g, "")
    .trim()
    .slice(0, 60);

  const ourToken = randomBytes(32).toString("base64url");
  const id = randomUUID();
  const at = now();
  db.exec("BEGIN IMMEDIATE");
  try {
    // Pairing again with the same workspace replaces the link rather than making a second one.
    db.prepare("DELETE FROM workspace_peers WHERE url = ?").run(url);
    db.prepare(
      "INSERT INTO workspace_peers(id, name, url, our_token, their_token_hash, direction, created_at, last_pong_at) VALUES (?, ?, ?, ?, ?, 'invited', ?, ?)",
    ).run(
      id,
      name || "Vibe Kanban",
      url,
      theirToken,
      hashToken(ourToken),
      at,
      at,
    );
    db.prepare(
      "UPDATE workspace_peer_invites SET used_at = ?, used_by = ? WHERE id = ?",
    ).run(at, url, row.id);
    db.exec("COMMIT");
  } catch (error) {
    try {
      db.exec("ROLLBACK");
    } catch {
      /* keep the original failure */
    }
    throw error;
  }
  // ourToken is what they must send us; it is returned once and stored only as a hash.
  return { peer: peerById(db, id), token: ourToken };
}

/**
 * Pairing with a workspace that gave us a code, from whichever process is holding the database — the server, or
 * somebody at a terminal. We generate the secret they will use for us and send it; they answer with the one we use
 * for them. After this neither side needs the code again.
 */
async function pairPeer(db, args = {}) {
  const url = peerUrl(args.url);
  const selfUrl = String(
    args.selfUrl || setting(db, "workspace_self_url", "") || "",
  ).trim();
  if (!selfUrl)
    fail(
      "this workspace has no address others can reach yet: open it to the network first",
    );
  if (peerUrl(selfUrl) === url) fail("a workspace cannot pair with itself");
  // The same fallback the server uses, so a workspace introduces itself the same way from either process.
  const selfName = String(
    args.selfName ||
      setting(db, "workspace_name", "") ||
      workspaceRoot.split(sep).filter(Boolean).pop() ||
      "Vibe Kanban",
  );
  const callbackToken = newPeerSecret();
  const send = args.fetchImpl || fetch;
  const response = await send(`${url}/api/peers/accept`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      token: String(args.token || "").trim(),
      url: selfUrl,
      name: selfName,
      callbackToken,
    }),
    signal: AbortSignal.timeout(15_000),
  });
  const text = await response.text();
  let answer = null;
  try {
    answer = text ? JSON.parse(text) : null;
  } catch {
    answer = null;
  }
  if (!response.ok)
    fail(answer?.error || `the other workspace answered ${response.status}`);
  if (!answer?.token) fail("the other workspace did not complete the pairing");
  return savePeer(db, {
    url,
    name: answer.name,
    ourToken: answer.token,
    theirToken: callbackToken,
  });
}

/** Recorded on the side that made the pairing request, once the other side has answered. */
function savePeer(db, args = {}) {
  const url = peerUrl(args.url);
  const name = String(args.name || "Vibe Kanban")
    .replace(/[\u0000-\u001f<>]/g, "")
    .trim()
    .slice(0, 60);
  const ourToken = String(args.ourToken || "").trim();
  const theirToken = String(args.theirToken || "").trim();
  if (!ourToken || !theirToken)
    fail("a pairing needs a secret in each direction");
  const id = randomUUID();
  const at = now();
  db.prepare("DELETE FROM workspace_peers WHERE url = ?").run(url);
  db.prepare(
    "INSERT INTO workspace_peers(id, name, url, our_token, their_token_hash, direction, created_at, last_pong_at) VALUES (?, ?, ?, ?, ?, 'accepted', ?, ?)",
  ).run(
    id,
    name || "Vibe Kanban",
    url,
    ourToken,
    hashToken(theirToken),
    at,
    at,
  );
  return peerById(db, id);
}

/** Who is calling, by the secret they present. Nothing else identifies a peer. */
function peerByToken(db, token) {
  const value = String(token || "").trim();
  if (!value) return null;
  return peerRow(
    db
      .prepare(
        "SELECT * FROM workspace_peers WHERE their_token_hash = ? AND revoked_at IS NULL",
      )
      .get(hashToken(value)),
  );
}

/** They called: they are alive, and so is the link from their side. */
function recordPeerPong(db, id) {
  db.prepare("UPDATE workspace_peers SET last_pong_at = ? WHERE id = ?").run(
    now(),
    String(id),
  );
  return peerById(db, id);
}

/** We called: whether they answered is the only thing that decides whether they are there. */
function recordPeerPing(db, id, answered) {
  const at = now();
  if (answered)
    db.prepare(
      "UPDATE workspace_peers SET last_ping_at = ?, last_pong_at = ? WHERE id = ?",
    ).run(at, at, String(id));
  else
    db.prepare("UPDATE workspace_peers SET last_ping_at = ? WHERE id = ?").run(
      at,
      String(id),
    );
  return peerById(db, id);
}

/** Hanging up. One-sided on purpose: neither workspace needs the other's permission to stop. */
function revokePeer(db, args) {
  const id = String(args.id || args._?.[1] || "").trim();
  const peer = peerById(db, id);
  if (!peer) fail(`peer not found: ${id}`);
  if (peer.revokedAt) return { revoked: false, id };
  db.prepare("UPDATE workspace_peers SET revoked_at = ? WHERE id = ?").run(
    now(),
    id,
  );
  return { revoked: true, id, name: peer.name };
}

/**
 * Co-working a ticket with another workspace.
 *
 * It starts on the ticket: this workspace asks another to take part of it, and that side's own agent does the work
 * on that side's own machine. Each keeps its own row, because each agreed to its own thing and neither is running
 * the other.
 */
/**
 * Co-work used to hand somebody an invitation into this workspace. It is now a link between two whole workspaces
 * about one ticket, so the row needs the two halves of that link — the secret we present and the hash of the one we
 * accept — and more states than "invited or working". SQLite cannot widen a CHECK or drop a NOT NULL in place, so a
 * database written by the old shape is rebuilt once, here, keeping every row it already had.
 */
function migrateCoworkSessions(db) {
  const columns = db.prepare("PRAGMA table_info(ticket_cowork)").all();
  if (!columns.length || columns.some((column) => column.name === "our_token"))
    return;
  db.exec("BEGIN IMMEDIATE");
  try {
    db.exec(`
      CREATE TABLE ticket_cowork_next (
        id TEXT PRIMARY KEY,
        ticket_id INTEGER,
        peer_url TEXT NOT NULL,
        peer_name TEXT NOT NULL,
        peer_code TEXT NOT NULL DEFAULT '',
        direction TEXT NOT NULL CHECK(direction IN ('sent','received')),
        status TEXT NOT NULL CHECK(status IN ('invited','accepted','declined','working','reviewing','done')),
        part TEXT NOT NULL DEFAULT '',
        remote_ticket_id INTEGER,
        our_token TEXT NOT NULL DEFAULT '',
        their_token_hash TEXT NOT NULL DEFAULT '',
        join_code TEXT NOT NULL DEFAULT '',
        title TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        last_sync_at TEXT,
        UNIQUE(direction, ticket_id, peer_code),
        UNIQUE(direction, peer_code, remote_ticket_id)
      );
      INSERT INTO ticket_cowork_next(
        id, ticket_id, peer_url, peer_name, peer_code, direction, status, part,
        remote_ticket_id, join_code, title, created_at, updated_at)
      SELECT
        id,
        -- A received row used to borrow the remote number as a stand-in; nothing here has been copied yet.
        CASE WHEN direction = 'received' THEN NULL ELSE ticket_id END,
        peer_url, peer_name,
        -- Whatever code the old invitation carried, which is all the identity those rows have.
        CASE WHEN instr(invite_url, '#') > 1 AND invite_url NOT LIKE 'http%'
             THEN substr(invite_url, 1, instr(invite_url, '#') - 1) ELSE '' END,
        direction, status, part, remote_ticket_id, invite_url, title, created_at, updated_at
      FROM ticket_cowork;
      DROP TABLE ticket_cowork;
      ALTER TABLE ticket_cowork_next RENAME TO ticket_cowork;
      CREATE INDEX IF NOT EXISTS ticket_cowork_ticket_idx ON ticket_cowork(ticket_id, status);
    `);
    db.exec("COMMIT");
  } catch (error) {
    try {
      db.exec("ROLLBACK");
    } catch {
      /* Nothing to undo. */
    }
    throw error;
  }
}
function coworkRow(row) {
  if (!row) return null;
  return {
    id: row.id,
    /** The ticket on this machine. Null on an invitation that has not been taken up yet. */
    ticketId: row.ticket_id === null ? null : Number(row.ticket_id),
    peerUrl: row.peer_url,
    peerName: row.peer_name,
    peerCode: row.peer_code || "",
    direction: row.direction,
    status: row.status,
    part: row.part || "",
    remoteTicketId:
      row.remote_ticket_id === null || row.remote_ticket_id === undefined
        ? null
        : Number(row.remote_ticket_id),
    /** Shown once, on the side that minted it. Never handed out again. */
    joinCode: row.join_code || "",
    title: row.title || "",
    /** True once both sides hold each other's secret, which is what makes the link usable. */
    live: Boolean(row.our_token && row.their_token_hash),
    /**
     * Whether they have answered lately. A link that has gone quiet is not broken — the other laptop is shut, or
     * on another network — but it is why an invitation can be sent again without anything being stuck.
     */
    online: Boolean(
      row.our_token &&
        row.their_token_hash &&
        Date.parse(row.last_pong_at || row.last_sync_at || row.updated_at) >
          Date.now() - COWORK_OFFLINE_MS,
    ),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    lastSyncAt: row.last_sync_at || null,
    lastPingAt: row.last_ping_at || null,
    lastPongAt: row.last_pong_at || null,
    /** Their ticket's state as they last reported it: how far along, and whether their agent is running. */
    theirState: readJsonColumn(row.their_state),
    /** The side that opened the co-work leads it: it divides, publishes and calls the review. */
    role: row.direction === "sent" ? "leader" : "participant",
    /** Which plan is on the table, and which one this side has agreed to. Zero means none. */
    planRevision: Number(row.plan_revision) || 0,
    approvedRevision: Number(row.approved_revision) || 0,
  };
}

/** Three missed rounds: long enough to ride out a sleep, short enough that a closed laptop shows as gone. */
const COWORK_OFFLINE_MS = 90_000;

/** We called them. Whether they were there is a separate fact, recorded when they answer. */
function recordCoworkPing(db, id) {
  db.prepare("UPDATE ticket_cowork SET last_ping_at = ? WHERE id = ?").run(
    now(),
    String(id),
  );
  return coworkById(db, id);
}

/** They answered, or they called us — either way they are there, and so is the link from their side. */
function recordCoworkPong(db, id) {
  const at = now();
  db.prepare(
    "UPDATE ticket_cowork SET last_pong_at = ?, last_sync_at = ? WHERE id = ?",
  ).run(at, at, String(id));
  return coworkById(db, id);
}

/**
 * Hanging up on a co-worker.
 *
 * One-sided and deliberate, like unpairing: this side lets go, the secrets stop working from here, and what was
 * said is gone with them. The ticket stays — it is this workspace's ticket and always was — and the other side
 * keeps its own record until it lets go too, because neither needs the other's permission.
 *
 * It exists because a link that has gone quiet is ambiguous: they may be coming back, or their workspace may be
 * gone for good. Waiting is one answer and starting over is the other, and only the person can say which.
 */
function dropCowork(db, args = {}) {
  const id = String(args.id || "").trim();
  const entry = coworkById(db, id);
  if (!entry) fail(`co-work entry not found: ${id}`);
  db.prepare("DELETE FROM cowork_messages WHERE cowork_id = ?").run(id);
  db.prepare("DELETE FROM ticket_cowork WHERE id = ?").run(id);
  return { dropped: true, ticketId: entry.ticketId, peerName: entry.peerName };
}

const PART_STATUSES = ["todo", "doing", "blocked", "review", "done"];

function coworkPartRow(row) {
  if (!row) return null;
  const dependsOn = readJsonColumn(row.depends_on);
  return {
    id: row.id,
    coworkId: row.cowork_id,
    /** The workspace code of whoever it belongs to, which means the same thing on both machines. */
    ownerCode: row.owner_code || "",
    title: row.title,
    status: row.status,
    progress: Number(row.progress) || 0,
    /** Parts this one cannot start before, whosever they are. */
    dependsOn: Array.isArray(dependsOn) ? dependsOn : [],
    planRevision: Number(row.plan_revision) || 0,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

/**
 * Refusing a plan that cannot be worked.
 *
 * A cycle is two agents each waiting for the other with no error anywhere — the worst kind of failure, because
 * nothing is wrong until nothing happens. It is cheaper to refuse the division and ask again than to discover it
 * at three in the morning with both runs parked.
 */
function assertNoCycles(parts) {
  const byId = new Map(parts.map((part) => [part.id, part]));
  const state = new Map();
  const walk = (id, trail) => {
    if (state.get(id) === "done") return;
    if (state.get(id) === "open")
      fail(
        `these parts wait on each other and nothing could start: ${[...trail, id]
          .map((key) => byId.get(key)?.title || key)
          .join(" → ")}`,
      );
    state.set(id, "open");
    for (const next of byId.get(id)?.dependsOn || [])
      if (byId.has(next)) walk(next, [...trail, id]);
    state.set(id, "done");
  };
  for (const part of parts) walk(part.id, []);
  return parts;
}

/** Everything a part is waiting on that has not finished, whichever workspace owns it. */
function unmetDependencies(db, args = {}) {
  const coworkId = String(args.coworkId || "").trim();
  const part = listCoworkParts(db, { coworkId }).find(
    (item) => item.id === String(args.id || ""),
  );
  if (!part) fail(`part not found: ${args.id}`);
  const byId = new Map(
    listCoworkParts(db, { coworkId }).map((item) => [item.id, item]),
  );
  return part.dependsOn
    .map((id) => byId.get(id))
    .filter((item) => item && item.status !== "done");
}

function listCoworkParts(db, args = {}) {
  const coworkId = String(args.coworkId || args.cowork_id || "").trim();
  if (!coworkId) return [];
  return db
    .prepare(
      "SELECT * FROM cowork_parts WHERE cowork_id = ? ORDER BY created_at",
    )
    .all(coworkId)
    .map(coworkPartRow);
}

/** Writing a piece of the work down, whoever it belongs to. Editing one is the same call with the same id. */
function saveCoworkPart(db, args = {}) {
  const coworkId = String(args.coworkId || "").trim();
  if (!coworkById(db, coworkId)) fail(`co-work entry not found: ${coworkId}`);
  const title = String(args.title || "").trim().slice(0, 200);
  if (!title) fail("a part needs a title");
  const status = PART_STATUSES.includes(String(args.status))
    ? String(args.status)
    : "todo";
  const progress = Math.max(0, Math.min(100, Number(args.progress) || 0));
  const id = String(args.id || "").trim() || randomUUID();
  const at = String(args.updatedAt || now());
  const dependsOn = [
    ...new Set(
      (Array.isArray(args.dependsOn) ? args.dependsOn : [])
        .map((value) => String(value || "").trim())
        .filter((value) => value && value !== id),
    ),
  ];
  const revision =
    args.planRevision === undefined
      ? coworkById(db, coworkId)?.planRevision || 0
      : Number(args.planRevision) || 0;
  // Judged before the write, on the graph this change would make. Checking afterwards left the bad edge in the
  // database when it threw: the command failed, the plan was quietly wrong, and only the next reader found out.
  assertNoCycles([
    ...listCoworkParts(db, { coworkId }).filter((part) => part.id !== id),
    { id, title, dependsOn },
  ]);
  db.prepare(
    `INSERT INTO cowork_parts(id, cowork_id, owner_code, title, status, progress, depends_on, plan_revision, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET
       owner_code = excluded.owner_code, title = excluded.title, status = excluded.status,
       progress = excluded.progress, depends_on = excluded.depends_on,
       plan_revision = excluded.plan_revision, updated_at = excluded.updated_at
     WHERE excluded.updated_at >= cowork_parts.updated_at`,
  ).run(
    id,
    coworkId,
    String(args.ownerCode || "").toUpperCase(),
    title,
    status,
    progress,
    JSON.stringify(dependsOn),
    revision,
    String(args.createdAt || at),
    at,
  );
  return coworkPartRow(
    db.prepare("SELECT * FROM cowork_parts WHERE id = ?").get(id),
  );
}

/**
 * Dropping a part.
 *
 * Refused while something still waits on it, because the alternative is an orphan: a part that can never start
 * and an agent parked on a thing that no longer exists. Clearing the edges is a decision, so it is asked for.
 */
function deleteCoworkPart(db, args = {}) {
  const id = String(args.id || "").trim();
  const row = db.prepare("SELECT * FROM cowork_parts WHERE id = ?").get(id);
  if (!row) fail(`part not found: ${id}`);
  const dependents = listCoworkParts(db, { coworkId: row.cowork_id }).filter(
    (part) => part.dependsOn.includes(id),
  );
  if (dependents.length && !args.force)
    fail(
      `${dependents.map((part) => part.title).join(", ")} still wait${dependents.length === 1 ? "s" : ""} on this; clear that first, or pass force`,
    );
  for (const part of dependents)
    saveCoworkPart(db, {
      ...part,
      coworkId: row.cowork_id,
      dependsOn: part.dependsOn.filter((value) => value !== id),
      updatedAt: now(),
    });
  db.prepare("DELETE FROM cowork_parts WHERE id = ?").run(id);
  return { deleted: true, id, freed: dependents.map((part) => part.id) };
}

/**
 * Moving the plan on.
 *
 * Every edit after a plan was published makes it a different plan, so the approvals of the old one stop
 * counting. Said out loud rather than inferred: the whole value of "everybody approved" is that it is true.
 */
function bumpCoworkRevision(db, args = {}) {
  const id = String(args.id || "").trim();
  const entry = coworkById(db, id);
  if (!entry) fail(`co-work entry not found: ${id}`);
  const next = entry.planRevision + 1;
  db.prepare(
    "UPDATE ticket_cowork SET plan_revision = ?, approved_revision = 0, updated_at = ? WHERE id = ?",
  ).run(next, now(), id);
  return coworkById(db, id);
}

/**
 * Following the leader's numbering.
 *
 * Which plan is on the table is one fact, and the side that publishes owns it. A participant adopts it; a new
 * number means a different plan, so this side's approval of the old one stops counting.
 */
function adoptCoworkRevision(db, args = {}) {
  const id = String(args.id || "").trim();
  const entry = coworkById(db, id);
  if (!entry) fail(`co-work entry not found: ${id}`);
  const revision = Number(args.revision) || 0;
  if (revision === entry.planRevision) return entry;
  db.prepare(
    `UPDATE ticket_cowork SET plan_revision = ?,
       approved_revision = CASE WHEN approved_revision = ? THEN approved_revision ELSE 0 END,
       updated_at = ? WHERE id = ?`,
  ).run(revision, revision, now(), id);
  return coworkById(db, id);
}

/** What the other side has told us they have approved, which is the leader's half of the same fact. */
function recordCoworkApproval(db, args = {}) {
  const id = String(args.id || "").trim();
  db.prepare(
    "UPDATE ticket_cowork SET approved_revision = ?, updated_at = ? WHERE id = ?",
  ).run(Number(args.revision) || 0, now(), id);
  return coworkById(db, id);
}

/** This side agreeing to the plan as it currently stands. An approval names the revision it is about. */
function approveCoworkPlan(db, args = {}) {
  const id = String(args.id || "").trim();
  const entry = coworkById(db, id);
  if (!entry) fail(`co-work entry not found: ${id}`);
  const revision = Number(args.revision ?? entry.planRevision);
  if (!revision) fail("there is no published plan to approve yet");
  if (revision !== entry.planRevision)
    fail(
      `that approval is for revision ${revision}; the plan is now at ${entry.planRevision}`,
    );
  db.prepare(
    "UPDATE ticket_cowork SET approved_revision = ?, updated_at = ? WHERE id = ?",
  ).run(revision, now(), id);
  return coworkById(db, id);
}

/**
 * Taking in the other side's copy of the list.
 *
 * Item by item, and the newer clock wins — so both people can be editing different parts at the same time, or
 * the same one, and the two lists end up the same without either side being in charge. A part that is gone from
 * their copy is left alone: only whoever is looking at a part gets to delete it, and they say so directly.
 */
function mergeCoworkParts(db, args = {}) {
  const coworkId = String(args.coworkId || "").trim();
  if (!coworkById(db, coworkId)) fail(`co-work entry not found: ${coworkId}`);
  // Every field a part has, because a merge that drops one strips it from the original too: their copy comes
  // back without it, with the same clock, and overwrites what it was copied from. Dependencies were lost that
  // way and the only symptom was a plan that had forgotten what waited on what.
  for (const item of Array.isArray(args.parts) ? args.parts : [])
    saveCoworkPart(db, {
      id: item?.id,
      coworkId,
      ownerCode: item?.ownerCode,
      title: item?.title,
      status: item?.status,
      progress: item?.progress,
      dependsOn: item?.dependsOn,
      planRevision: item?.planRevision,
      createdAt: item?.createdAt,
      updatedAt: item?.updatedAt,
    });
  return listCoworkParts(db, { coworkId });
}

/** What they last told us about themselves. Their word for it, kept as they sent it. */
function setCoworkPeerState(db, args = {}) {
  const id = String(args.id || "").trim();
  db.prepare("UPDATE ticket_cowork SET their_state = ? WHERE id = ?").run(
    JSON.stringify(args.state || {}),
    id,
  );
  return coworkById(db, id);
}

/** Long enough to outlast a slow run, short enough that nobody comes back from lunch to a parked agent. */
const WAIT_DEADLINE_MS = 20 * 60 * 1000;

function coworkWaitRow(row) {
  if (!row) return null;
  const waitingOn = readJsonColumn(row.waiting_on);
  return {
    id: row.id,
    ticketId: Number(row.ticket_id),
    coworkId: row.cowork_id || null,
    kind: row.kind,
    waitingOn: Array.isArray(waitingOn) ? waitingOn : [],
    sessionId: row.session_id || null,
    requestId: row.request_id || null,
    deadlineAt: row.deadline_at,
    status: row.status,
    reason: row.reason || "",
    createdAt: row.created_at,
    resolvedAt: row.resolved_at || null,
  };
}

/**
 * Parking an agent until something it needs happens.
 *
 * The one primitive behind every kind of waiting here: a part somebody else has to finish, a question asked
 * across the link, a plan everybody has to approve. Written down rather than held in memory because a wait has
 * to outlive a restart — and because a wait nobody ever answers is the failure this exists to prevent.
 */
function openCoworkWait(db, args = {}) {
  const ticketId = Number(args.ticketId);
  requireTicket(db, ticketId);
  const kind = String(args.kind || "part");
  if (!["part", "reply", "approval"].includes(kind))
    fail("a wait is for a part, a reply or an approval");
  const at = now();
  const id = randomUUID();
  db.prepare(
    `INSERT INTO cowork_waits(id, ticket_id, cowork_id, kind, waiting_on, session_id, request_id, deadline_at, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    id,
    ticketId,
    args.coworkId ? String(args.coworkId) : null,
    kind,
    JSON.stringify(
      (Array.isArray(args.waitingOn) ? args.waitingOn : [args.waitingOn])
        .map((value) => String(value || "").trim())
        .filter(Boolean),
    ),
    args.sessionId ? String(args.sessionId) : null,
    args.requestId ? String(args.requestId) : null,
    new Date(
      Date.parse(at) + (Number(args.timeoutMs) || WAIT_DEADLINE_MS),
    ).toISOString(),
    at,
  );
  return coworkWaitRow(
    db.prepare("SELECT * FROM cowork_waits WHERE id = ?").get(id),
  );
}

function listCoworkWaits(db, args = {}) {
  const ticketId = Number(args.ticketId ?? args.ticket_id);
  const clauses = [];
  const values = [];
  if (Number.isInteger(ticketId)) {
    clauses.push("ticket_id = ?");
    values.push(ticketId);
  }
  if (args.status) {
    clauses.push("status = ?");
    values.push(String(args.status));
  }
  return db
    .prepare(
      `SELECT * FROM cowork_waits${clauses.length ? ` WHERE ${clauses.join(" AND ")}` : ""} ORDER BY created_at`,
    )
    .all(...values)
    .map(coworkWaitRow);
}

/**
 * Waking a waiter.
 *
 * Always with an answer, including when the answer is bad: a part was deleted, an owner stopped answering, a
 * deadline passed. An agent that resumes and reports is recoverable; an agent still parked at midnight is not.
 */
function closeCoworkWait(db, args = {}) {
  const id = String(args.id || "").trim();
  const status = String(args.status || "ready");
  if (!["ready", "failed", "abandoned"].includes(status))
    fail("a wait ends ready, failed or abandoned");
  const result = db
    .prepare(
      "UPDATE cowork_waits SET status = ?, reason = ?, resolved_at = ? WHERE id = ? AND status = 'waiting'",
    )
    .run(status, String(args.reason || "").slice(0, 500), now(), id);
  if (!result.changes) return null;
  return coworkWaitRow(
    db.prepare("SELECT * FROM cowork_waits WHERE id = ?").get(id),
  );
}

/**
 * Every wait on a ticket that can now be woken, and why.
 *
 * Pure: it decides, and the caller does the waking — which is what lets the same rule serve a parked gateway
 * session and a terminal blocking on the same rows.
 */
function settleCoworkWaits(db, args = {}) {
  const ticketId = Number(args.ticketId);
  const waits = listCoworkWaits(db, { ticketId, status: "waiting" });
  if (!waits.length) return [];
  const parts = new Map();
  for (const link of listCowork(db, { ticketId }))
    for (const part of listCoworkParts(db, { coworkId: link.id }))
      parts.set(part.id, { ...part, link });
  const at = Date.now();
  const settled = [];
  for (const wait of waits) {
    if (Date.parse(wait.deadlineAt) <= at) {
      settled.push({
        wait,
        status: "failed",
        reason: `nothing moved in ${Math.round((Date.parse(wait.deadlineAt) - Date.parse(wait.createdAt)) / 60000)} minutes`,
      });
      continue;
    }
    if (wait.kind === "part") {
      const known = wait.waitingOn.map((id) => parts.get(id));
      const gone = wait.waitingOn.filter((id) => !parts.get(id));
      if (gone.length) {
        settled.push({
          wait,
          status: "failed",
          reason: "the part you were waiting on was removed from the plan",
        });
        continue;
      }
      // A quiet owner is bad news rather than more waiting: they may not be coming back this hour.
      const quiet = known.find(
        (part) => part.ownerCode !== args.selfCode && !part.link.online,
      );
      if (quiet) {
        settled.push({
          wait,
          status: "failed",
          reason: `${quiet.link.peerName} has stopped answering, so ${quiet.title} may not move`,
        });
        continue;
      }
      if (known.every((part) => part.status === "done"))
        settled.push({
          wait,
          status: "ready",
          reason: known.map((part) => part.title).join(", "),
        });
      continue;
    }
    if (wait.kind === "approval") {
      const links = listCowork(db, { ticketId }).filter((link) => link.live);
      const revision = Number(wait.waitingOn[0]) || 0;
      if (links.length && links.every((link) => link.approvedRevision >= revision))
        settled.push({
          wait,
          status: "ready",
          reason: `${links.map((link) => link.peerName).join(", ")} approved revision ${revision}`,
        });
      continue;
    }
    if (wait.kind === "reply") {
      const since = wait.createdAt;
      const reply = wait.waitingOn
        .map((coworkId) =>
          listCoworkMessages(db, { coworkId, since }).find(
            (message) => message.origin === "theirs",
          ),
        )
        .find(Boolean);
      if (reply)
        settled.push({ wait, status: "ready", reason: reply.body.slice(0, 400) });
    }
  }
  return settled;
}

/** Every link worth calling: both secrets held, and not hung up on. */
function liveCowork(db) {
  return listCowork(db, {}).filter((entry) => entry.live);
}

function listCowork(db, args = {}) {
  const ticketId = Number(args.ticket_id ?? args.ticketId ?? args._?.[1]);
  const rows = Number.isInteger(ticketId)
    ? db
        .prepare(
          "SELECT * FROM ticket_cowork WHERE ticket_id = ? ORDER BY created_at",
        )
        .all(ticketId)
    : db
        .prepare("SELECT * FROM ticket_cowork ORDER BY created_at DESC LIMIT 100")
        .all();
  return rows.map(coworkRow);
}

function coworkById(db, id) {
  return coworkRow(
    db.prepare("SELECT * FROM ticket_cowork WHERE id = ?").get(String(id)),
  );
}

/**
 * The secret a co-work link is held together by, and the only thing it authorises.
 *
 * It is not a session and not a member: presenting it says "I am the workspace this one ticket was shared with",
 * and every endpoint that takes it works on that row alone. There is no path from here to the rest of the
 * workspace, which is the whole difference between co-work and letting somebody in.
 */
function coworkByToken(db, token) {
  const value = String(token || "").trim();
  if (!value) return null;
  return coworkRow(
    db
      .prepare(
        "SELECT * FROM ticket_cowork WHERE their_token_hash = ? AND their_token_hash <> '' AND status <> 'declined'",
      )
      .get(hashToken(value)),
  );
}

/**
 * Asking another workspace to take part of a ticket.
 *
 * Recorded before they have answered, with the secret they will present back to us stored only as a hash. What
 * they are given — `CODE#secret` — names this workspace and this one ticket, and opens nothing else anywhere.
 */
function openCowork(db, args = {}) {
  const ticketId = Number(args.ticketId);
  const ticket = requireTicket(db, ticketId);
  const at = now();
  const id = randomUUID();
  const theirSecret = newPeerSecret();
  const code = String(args.peerCode || "").toUpperCase();

  // Asking again is allowed and often necessary — an invitation can be missed, or the other machine can have
  // been away when it arrived. What it must not do is cut a link that is already working: minting a new secret
  // would invalidate the one they are using, so a live link is refreshed rather than replaced.
  const existing = db
    .prepare(
      "SELECT * FROM ticket_cowork WHERE direction = 'sent' AND ticket_id = ? AND peer_code = ?",
    )
    .get(ticketId, code);
  if (existing?.our_token && existing?.their_token_hash) {
    if (args.part !== undefined)
      db.prepare(
        "UPDATE ticket_cowork SET part = ?, updated_at = ? WHERE id = ?",
      ).run(String(args.part || "").slice(0, 500), at, existing.id);
    return { ...coworkById(db, existing.id), secret: null, already: true };
  }
  // An invitation made to hand over by other means has nobody in mind yet, and so has no address to keep.
  const url = args.peerUrl ? peerUrl(args.peerUrl) : "";
  db.prepare(
    `INSERT INTO ticket_cowork(
       id, ticket_id, peer_url, peer_name, peer_code, direction, status, part,
       their_token_hash, join_code, title, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, 'sent', 'invited', ?, ?, ?, ?, ?, ?)
     ON CONFLICT(direction, ticket_id, peer_code) DO UPDATE SET
       status = 'invited', part = excluded.part, peer_name = excluded.peer_name,
       peer_url = excluded.peer_url, their_token_hash = excluded.their_token_hash,
       join_code = excluded.join_code, updated_at = excluded.updated_at`,
  ).run(
    id,
    ticketId,
    url,
    String(args.peerName || "Vibe Kanban").slice(0, 60),
    code,
    String(args.part || "").slice(0, 500),
    hashToken(theirSecret),
    String(args.joinCode || "").slice(0, 200),
    String(ticket.title || "").slice(0, 200),
    at,
    at,
  );
  const row = db
    .prepare(
      "SELECT * FROM ticket_cowork WHERE direction = 'sent' AND ticket_id = ? AND peer_code = ?",
    )
    .get(ticketId, code);
  // Returned once, to be put in the invitation and then forgotten by this side.
  return { ...coworkRow(row), secret: theirSecret };
}

/**
 * Recorded on the side that was asked, before anybody has decided anything.
 *
 * Nothing of their workspace is fetched here and no ticket is made: an invitation is a sentence about some work
 * and a code for finding whoever sent it. Taking it up is a separate, deliberate act.
 */
function recordCoworkReceived(db, args = {}) {
  const at = now();
  const id = randomUUID();
  const url = peerUrl(args.peerUrl);
  const parsed = parseJoinCode(String(args.invite || ""));
  const code = String(args.peerCode || parsed.code || "").toUpperCase();
  const remoteTicketId = Number(args.remoteTicketId) || null;
  db.prepare(
    `INSERT INTO ticket_cowork(
       id, ticket_id, peer_url, peer_name, peer_code, direction, status, part,
       remote_ticket_id, join_code, title, created_at, updated_at)
     VALUES (?, NULL, ?, ?, ?, 'received', 'invited', ?, ?, ?, ?, ?, ?)
     ON CONFLICT(direction, peer_code, remote_ticket_id) DO UPDATE SET
       status = 'invited', part = excluded.part, title = excluded.title,
       peer_url = excluded.peer_url, peer_name = excluded.peer_name,
       join_code = excluded.join_code, updated_at = excluded.updated_at`,
  ).run(
    id,
    url,
    String(args.peerName || "Vibe Kanban").slice(0, 60),
    code,
    String(args.part || "").slice(0, 500),
    remoteTicketId,
    String(args.invite || "").slice(0, 200),
    String(args.title || "").slice(0, 200),
    at,
    at,
  );
  return coworkRow(
    db
      .prepare(
        "SELECT * FROM ticket_cowork WHERE direction = 'received' AND peer_code = ? AND remote_ticket_id IS ?",
      )
      .get(code, remoteTicketId),
  );
}

/**
 * The far half of taking up an invitation, run on the workspace that sent it.
 *
 * They present the secret from the invitation and the one they want us to use for them; they get back what the
 * work is. That exchange is the whole of the trust: after it, each side holds one secret good for one ticket.
 */
function acceptCowork(db, args = {}) {
  const token = String(args.token || "").trim();
  const row = token
    ? db
        .prepare(
          "SELECT * FROM ticket_cowork WHERE their_token_hash = ? AND direction = 'sent'",
        )
        .get(hashToken(token))
    : null;
  // One answer for every way an invitation can be no good: which one it was is not theirs to learn.
  if (!row || row.status === "declined") fail("that invitation is not valid");

  const callbackToken = String(args.callbackToken || "").trim();
  if (callbackToken.length < 20)
    fail("a workspace must supply a callback secret");
  const at = now();
  db.prepare(
    `UPDATE ticket_cowork SET status = 'accepted', our_token = ?, peer_name = ?, peer_url = ?,
       peer_code = ?, remote_ticket_id = ?, updated_at = ?, last_sync_at = ? WHERE id = ?`,
  ).run(
    callbackToken,
    String(args.name || row.peer_name || "Vibe Kanban")
      .replace(/[\u0000-\u001f<>]/g, "")
      .trim()
      .slice(0, 60),
    args.url ? peerUrl(args.url) : row.peer_url,
    String(args.code || row.peer_code || "").toUpperCase(),
    Number(args.remoteTicketId) || row.remote_ticket_id || null,
    at,
    at,
    row.id,
  );
  return coworkById(db, row.id);
}

/** Once they have answered, this side knows which secret to present and where they keep the work. */
function completeCowork(db, args = {}) {
  const id = String(args.id || "").trim();
  const at = now();
  db.prepare(
    `UPDATE ticket_cowork SET status = ?, our_token = ?, peer_name = ?, peer_code = ?,
       peer_url = ?, remote_ticket_id = ?, ticket_id = COALESCE(?, ticket_id),
       updated_at = ?, last_sync_at = ? WHERE id = ?`,
  ).run(
    String(args.status || "accepted"),
    String(args.ourToken || ""),
    String(args.peerName || "Vibe Kanban").slice(0, 60),
    String(args.peerCode || "").toUpperCase(),
    peerUrl(args.peerUrl),
    Number(args.remoteTicketId) || null,
    Number(args.ticketId) || null,
    at,
    at,
    id,
  );
  return coworkById(db, id);
}

const COWORK_STATUSES = [
  "invited",
  "accepted",
  "declined",
  "working",
  "reviewing",
  "done",
];

function setCoworkStatus(db, args = {}) {
  const id = String(args.id || "").trim();
  const status = String(args.status || "").trim();
  if (!COWORK_STATUSES.includes(status))
    fail(`a co-work status must be one of: ${COWORK_STATUSES.join(", ")}`);
  const result = db
    .prepare("UPDATE ticket_cowork SET status = ?, updated_at = ? WHERE id = ?")
    .run(status, now(), id);
  if (!result.changes) fail(`co-work entry not found: ${id}`);
  return coworkById(db, id);
}

/** What this side has been asked to take on, once the work has been divided. */
function setCoworkPart(db, args = {}) {
  const id = String(args.id || "").trim();
  const at = now();
  const result = db
    .prepare(
      "UPDATE ticket_cowork SET part = ?, status = ?, updated_at = ? WHERE id = ?",
    )
    .run(
      String(args.part || "").slice(0, 500),
      COWORK_STATUSES.includes(String(args.status))
        ? String(args.status)
        : "working",
      at,
      id,
    );
  if (!result.changes) fail(`co-work entry not found: ${id}`);
  return coworkById(db, id);
}

/**
 * Copying the work onto this machine.
 *
 * A workspace does not accept another's rows into its board. It is told what the work is and writes its own
 * ticket for it, in its own numbering, which it then owns completely — its agent, its providers, its branch. The
 * link back is recorded as the source, by code rather than address, so it survives them moving.
 */
function mirrorCoworkTicket(db, args = {}) {
  const id = String(args.id || "").trim();
  const row = coworkById(db, id);
  if (!row) fail(`co-work entry not found: ${id}`);
  if (row.ticketId) return { cowork: row, ticket: requireTicket(db, row.ticketId) };
  const remote = args.ticket || {};
  const ticket = createTicket(db, {
    title: String(remote.title || row.title || "Co-work").slice(0, 200),
    type: "task",
    kind: remote.kind || undefined,
    raw_requirement: String(remote.raw_requirement || ""),
    specification: String(remote.specification || ""),
    source_type: "cowork",
    // Their number, under their name — not an address, which is the thing that goes stale.
    source_id: `${row.peerCode || row.peerName}#${row.remoteTicketId ?? ""}`,
    actor: row.peerName,
  });
  const updated = db
    .prepare(
      "UPDATE ticket_cowork SET ticket_id = ?, updated_at = ? WHERE id = ?",
    )
    .run(ticket.id, now(), id);
  if (!updated.changes) fail(`co-work entry not found: ${id}`);
  return { cowork: coworkById(db, id), ticket };
}

/**
 * The shared context: what the two sides have said to each other about this ticket.
 *
 * Both people work with their own agent, configured their own way, on their own machine — and see the other's
 * turns arrive here as they happen. Nothing is executed from this stream; it is what each side knows.
 */
function addCoworkMessage(db, args = {}) {
  const coworkId = String(args.coworkId || "").trim();
  if (!coworkById(db, coworkId)) fail(`co-work entry not found: ${coworkId}`);
  const kind = String(args.kind || "note");
  if (!["note", "agent", "part", "review", "status"].includes(kind))
    fail("a co-work message must be a note, agent, part, review or status");
  const origin = args.origin === "theirs" ? "theirs" : "ours";
  const id = String(args.id || "").trim() || randomUUID();
  const at = String(args.createdAt || now());
  db.prepare(
    `INSERT INTO cowork_messages(id, cowork_id, origin, kind, author, body, metadata, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO NOTHING`,
  ).run(
    id,
    coworkId,
    origin,
    kind,
    String(args.author || "").slice(0, 60),
    String(args.body || "").slice(0, 20000),
    typeof args.metadata === "string"
      ? args.metadata
      : JSON.stringify(args.metadata || {}),
    at,
  );
  return coworkMessageRow(
    db.prepare("SELECT * FROM cowork_messages WHERE id = ?").get(id),
  );
}

/** A JSON column written by this process, read back without letting a bad row take the request down. */
function readJsonColumn(value) {
  try {
    return JSON.parse(value || "{}");
  } catch {
    return {};
  }
}

function coworkMessageRow(row) {
  if (!row) return null;
  return {
    id: row.id,
    coworkId: row.cowork_id,
    origin: row.origin,
    kind: row.kind,
    author: row.author || "",
    body: row.body || "",
    metadata: readJsonColumn(row.metadata),
    createdAt: row.created_at,
  };
}

function listCoworkMessages(db, args = {}) {
  const coworkId = String(args.coworkId || args.cowork_id || "").trim();
  const since = String(args.since || "").trim();
  const rows = coworkId
    ? db
        .prepare(
          `SELECT * FROM cowork_messages WHERE cowork_id = ?${since ? " AND created_at > ?" : ""} ORDER BY created_at LIMIT 500`,
        )
        .all(...(since ? [coworkId, since] : [coworkId]))
    : [];
  return rows.map(coworkMessageRow);
}

/** Every co-work link on a ticket, with what has been said on each, for showing it all in one place. */
function coworkForTicket(db, ticketId) {
  return listCowork(db, { ticketId: Number(ticketId) }).map((entry) => ({
    ...entry,
    // The secret never leaves the database, whatever anything upstream asks for.
    joinCode: entry.direction === "sent" ? entry.joinCode : "",
    messages: listCoworkMessages(db, { coworkId: entry.id }),
    parts: listCoworkParts(db, { coworkId: entry.id }),
  }));
}

function memberRow(row) {
  if (!row) return null;
  return {
    id: row.id,
    displayName: row.display_name,
    role: row.role,
    inviteId: row.invite_id || null,
    // Null means the whole workspace; a number means that ticket and everything under it.
    scopeTicketId:
      row.scope_ticket_id === null || row.scope_ticket_id === undefined
        ? null
        : Number(row.scope_ticket_id),
    color: row.color || memberColor(row.id),
    createdAt: row.created_at,
    lastSeenAt: row.last_seen_at,
    revokedAt: row.revoked_at || null,
  };
}

/** Everyone who has joined, newest activity first. Revoked people are kept so past attribution still resolves. */
function listMembers(db, options = {}) {
  const rows = db
    .prepare(
      options.includeRevoked
        ? "SELECT * FROM workspace_members ORDER BY last_seen_at DESC"
        : "SELECT * FROM workspace_members WHERE revoked_at IS NULL ORDER BY last_seen_at DESC",
    )
    .all();
  return rows.map(memberRow);
}

function memberById(db, id) {
  if (!id) return null;
  return memberRow(
    db.prepare("SELECT * FROM workspace_members WHERE id = ?").get(String(id)),
  );
}

/**
 * The person running the workspace. There is exactly one, created the first time anything needs to attribute
 * something to them, so a single-machine workspace never has to think about members at all.
 */
function ownerMember(db) {
  const existing = db
    .prepare(
      "SELECT * FROM workspace_members WHERE role = 'owner' ORDER BY created_at LIMIT 1",
    )
    .get();
  if (existing) return memberRow(existing);
  const id = randomUUID();
  const at = now();
  db.prepare(
    "INSERT INTO workspace_members(id, display_name, role, invite_id, color, created_at, last_seen_at) VALUES (?, ?, 'owner', NULL, ?, ?, ?)",
  ).run(id, "Owner", memberColor(id), at, at);
  return memberById(db, id);
}

function touchMember(db, id) {
  if (!id) return;
  db.prepare("UPDATE workspace_members SET last_seen_at = ? WHERE id = ?").run(
    now(),
    String(id),
  );
}

function renameMember(db, args) {
  const id = String(args.id || args._?.[1] || "").trim();
  const displayName = validateDisplayName(args.name ?? args.display_name);
  const result = db
    .prepare(
      "UPDATE workspace_members SET display_name = ? WHERE id = ? AND revoked_at IS NULL",
    )
    .run(displayName, id);
  if (!result.changes) fail(`member not found: ${id}`);
  return memberById(db, id);
}

/** Revoking a person keeps their name on what they already did and ends every session they hold. */
function revokeMember(db, args) {
  const id = String(args.id || args._?.[1] || "").trim();
  const member = memberById(db, id);
  if (!member) fail(`member not found: ${id}`);
  if (member.role === "owner") fail("the owner cannot be revoked");
  if (member.revokedAt)
    return { revoked: false, id, reason: "already revoked" };
  db.prepare("UPDATE workspace_members SET revoked_at = ? WHERE id = ?").run(
    now(),
    id,
  );
  const sessions = db
    .prepare(
      "UPDATE gateway_auth_sessions SET revoked_at = ? WHERE member_id = ? AND revoked_at IS NULL",
    )
    .run(now(), id);
  return {
    revoked: true,
    id,
    displayName: member.displayName,
    sessions: Number(sessions.changes),
  };
}

/** `7d`, `12h`, `30m`, or a plain number of days. */
function parseDuration(value) {
  const text = String(value || "")
    .trim()
    .toLowerCase();
  if (!text) return null;
  const found = text.match(/^(\d+)\s*([dhm]?)$/);
  if (!found) fail("expiry must look like 7d, 12h, or 30m");
  const amount = Number(found[1]);
  if (!amount) fail("expiry must be greater than zero");
  const unit = { d: 86_400_000, h: 3_600_000, m: 60_000 }[found[2] || "d"];
  return amount * unit;
}

function inviteRow(row) {
  if (!row) return null;
  const expired = Boolean(row.expires_at && row.expires_at <= now());
  const usedUp = row.max_uses !== null && row.uses >= row.max_uses;
  return {
    id: row.id,
    label: row.label,
    role: row.role,
    createdAt: row.created_at,
    expiresAt: row.expires_at || null,
    maxUses: row.max_uses === null ? null : Number(row.max_uses),
    uses: Number(row.uses),
    ticketId:
      row.ticket_id === null || row.ticket_id === undefined
        ? null
        : Number(row.ticket_id),
    // "ticket" hands over that ticket and the work under it; "workspace" hands over everything.
    scope: row.scope === "ticket" ? "ticket" : "workspace",
    revokedAt: row.revoked_at || null,
    active: !row.revoked_at && !expired && !usedUp,
  };
}

/**
 * Creates a link that lets someone join. The token is returned exactly once and stored only as a hash, which is
 * what makes revoking a link meaningful rather than cosmetic.
 */
function createInvite(db, args = {}) {
  const role = String(args.role || "viewer").trim();
  if (!INVITE_ROLES.includes(role))
    fail(`invite role must be one of ${INVITE_ROLES.join(", ")}`);
  const label = String(args.label || "")
    .trim()
    .slice(0, 120);
  const ttl = parseDuration(args.expires);
  const maxUsesRaw = args.max_uses ?? args.maxUses;
  const maxUses =
    maxUsesRaw === undefined || maxUsesRaw === null || maxUsesRaw === ""
      ? null
      : Number(maxUsesRaw);
  if (
    maxUses !== null &&
    (!Number.isInteger(maxUses) || maxUses < 1 || maxUses > 1000)
  )
    fail("max uses must be a whole number between 1 and 1000");
  // An invite can be about one ticket: the person lands on it, and it is waiting for them when they arrive.
  const scope = String(args.scope || "workspace").trim();
  if (!MEMBER_SCOPES.includes(scope))
    fail(`invite scope must be one of ${MEMBER_SCOPES.join(", ")}`);
  const ticketRaw = args.ticket_id ?? args.ticketId;
  let ticketId = null;
  if (
    ticketRaw !== undefined &&
    ticketRaw !== null &&
    String(ticketRaw).trim() !== ""
  ) {
    ticketId = Number(ticketRaw);
    if (!Number.isInteger(ticketId) || ticketId < 1)
      fail("a ticket id must be a whole number");
    requireTicket(db, ticketId);
  }
  if (scope === "ticket" && !ticketId)
    fail("an invite scoped to a ticket needs --ticket <id>");
  const token = randomBytes(32).toString("base64url");
  const id = randomUUID();
  const createdAt = now();
  db.prepare(
    "INSERT INTO workspace_invites(id, token_hash, label, role, created_at, expires_at, max_uses, ticket_id, scope) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
  ).run(
    id,
    hashToken(token),
    label,
    role,
    createdAt,
    ttl ? new Date(Date.parse(createdAt) + ttl).toISOString() : null,
    maxUses,
    ticketId,
    scope,
  );
  return {
    ...inviteRow(
      db.prepare("SELECT * FROM workspace_invites WHERE id = ?").get(id),
    ),
    token,
  };
}

function listInvites(db) {
  return db
    .prepare("SELECT * FROM workspace_invites ORDER BY created_at DESC")
    .all()
    .map(inviteRow);
}

function revokeInvite(db, args) {
  const id = String(args.id || args._?.[1] || "").trim();
  const row = db
    .prepare("SELECT * FROM workspace_invites WHERE id = ?")
    .get(id);
  if (!row) fail(`invite not found: ${id}`);
  if (row.revoked_at) return { revoked: false, id, reason: "already revoked" };
  db.prepare("UPDATE workspace_invites SET revoked_at = ? WHERE id = ?").run(
    now(),
    id,
  );
  return { revoked: true, id };
}

/**
 * Turns a link into a person. Every rejection reads the same, because telling a stranger whether a token was real
 * but expired, or never existed at all, is telling them something they have not earned.
 */
function redeemInvite(db, args = {}) {
  const token = String(args.token || "").trim();
  const displayName = validateDisplayName(
    args.displayName ?? args.display_name ?? args.name,
  );
  if (!token) fail("that invite is not valid");
  const row = db
    .prepare("SELECT * FROM workspace_invites WHERE token_hash = ?")
    .get(hashToken(token));
  const invite = inviteRow(row);
  if (!invite || !invite.active) fail("that invite is not valid");
  const id = randomUUID();
  const at = now();
  let current_ticket = null;
  let current_scope = "workspace";
  db.exec("BEGIN IMMEDIATE");
  try {
    // Re-read inside the transaction: two people opening the last seat of a link at once must not both get in.
    const current = inviteRow(
      db.prepare("SELECT * FROM workspace_invites WHERE id = ?").get(invite.id),
    );
    if (!current.active) fail("that invite is not valid");
    current_ticket = current.ticketId;
    current_scope = current.scope;
    db.prepare(
      "INSERT INTO workspace_members(id, display_name, role, invite_id, color, created_at, last_seen_at, scope_ticket_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
    ).run(
      id,
      displayName,
      current.role,
      current.id,
      memberColor(id),
      at,
      at,
      // Scoped to the ticket the invite was about, or to nothing at all, which means the whole workspace.
      current.scope === "ticket" ? current.ticketId : null,
    );
    db.prepare("UPDATE workspace_invites SET uses = uses + 1 WHERE id = ?").run(
      current.id,
    );
    db.exec("COMMIT");
  } catch (error) {
    try {
      db.exec("ROLLBACK");
    } catch {
      /* keep the original failure */
    }
    throw error;
  }
  const member = memberById(db, id);
  // An invite made from a ticket is about that ticket: the person lands on it, and it is waiting for them.
  if (current_ticket !== null) {
    recordMention(db, {
      memberId: member.id,
      kind: "handoff",
      subjectType: "ticket",
      subjectId: String(current_ticket),
      text: args.invitedNote ? String(args.invitedNote) : "",
      createdBy: "invite",
    });
  }
  return {
    ...member,
    landing: current_ticket ? `/tickets/${current_ticket}` : "/",
  };
}

/**
 * Names written as @minh in a comment or an answer. Matched against the people who are actually here, longest name
 * first so "@minh nguyen" is one person rather than Minh plus a stray word.
 */
function findMentions(db, text) {
  const body = String(text || "");
  if (!body.includes("@")) return [];
  const people = listMembers(db).sort(
    (a, b) => b.displayName.length - a.displayName.length,
  );
  const found = new Map();
  for (const member of people) {
    const escaped = member.displayName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    // A name may contain spaces, so the boundary is what follows it, not a word break.
    const pattern = new RegExp(`@${escaped}(?![\\p{L}\\p{N}_-])`, "iu");
    if (pattern.test(body)) found.set(member.id, member);
  }
  return [...found.values()];
}

function mentionRow(row) {
  if (!row) return null;
  return {
    id: row.id,
    memberId: row.member_id,
    kind: row.kind,
    subjectType: row.subject_type,
    subjectId: row.subject_id,
    text: row.text,
    createdBy: row.created_by,
    createdAt: row.created_at,
    readAt: row.read_at || null,
    resolvedAt: row.resolved_at || null,
  };
}

function recordMention(db, input) {
  const id = randomUUID();
  db.prepare(
    "INSERT INTO workspace_mentions(id, member_id, kind, subject_type, subject_id, text, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
  ).run(
    id,
    String(input.memberId),
    input.kind === "handoff" ? "handoff" : "mention",
    String(input.subjectType || "ticket"),
    String(input.subjectId),
    String(input.text || "").slice(0, 2000),
    String(input.createdBy || ""),
    now(),
  );
  return mentionRow(
    db.prepare("SELECT * FROM workspace_mentions WHERE id = ?").get(id),
  );
}

/** Everything still waiting on one person, newest first. */
function listMentions(db, args = {}) {
  const memberId = String(args.memberId || args.member_id || "").trim();
  if (!memberId) fail("listing mentions needs a member");
  const rows = args.all
    ? db
        .prepare(
          "SELECT * FROM workspace_mentions WHERE member_id = ? ORDER BY created_at DESC LIMIT 100",
        )
        .all(memberId)
    : db
        .prepare(
          "SELECT * FROM workspace_mentions WHERE member_id = ? AND resolved_at IS NULL ORDER BY created_at DESC LIMIT 100",
        )
        .all(memberId);
  return rows.map(mentionRow);
}

function resolveMention(db, args) {
  const id = String(args.id || args._?.[1] || "").trim();
  const row = db
    .prepare("SELECT * FROM workspace_mentions WHERE id = ?")
    .get(id);
  if (!row) fail(`mention not found: ${id}`);
  if (args.memberId && row.member_id !== args.memberId)
    fail("that is not yours to clear");
  db.prepare(
    "UPDATE workspace_mentions SET resolved_at = ?, read_at = COALESCE(read_at, ?) WHERE id = ?",
  ).run(now(), now(), id);
  return mentionRow(
    db.prepare("SELECT * FROM workspace_mentions WHERE id = ?").get(id),
  );
}

function readMentions(db, args) {
  const memberId = String(args.memberId || "").trim();
  if (!memberId) fail("marking mentions read needs a member");
  const result = db
    .prepare(
      "UPDATE workspace_mentions SET read_at = ? WHERE member_id = ? AND read_at IS NULL",
    )
    .run(now(), memberId);
  return { read: Number(result.changes) };
}

/**
 * Gives a ticket to a named person. The ticket's own state is untouched — a handoff says who is being waited on,
 * which is the part the open-questions feature never had.
 */
function handoffTicket(db, args) {
  const ticketId = Number(args.ticket_id ?? args.ticketId ?? args._?.[1]);
  requireTicket(db, ticketId);
  const wanted = String(args.to || args.member || "")
    .trim()
    .replace(/^@/, "");
  const people = listMembers(db);
  const member =
    people.find((item) => item.id === wanted) ||
    people.find(
      (item) => item.displayName.toLowerCase() === wanted.toLowerCase(),
    );
  if (!member) fail(`nobody here is called ${wanted || "that"}`);
  const note = String(args.note || args.description || "").trim();
  const mention = recordMention(db, {
    memberId: member.id,
    kind: "handoff",
    subjectType: "ticket",
    subjectId: String(ticketId),
    text: note,
    createdBy: String(args.actor || "user"),
  });
  recordEvent(
    db,
    ticketId,
    "ticket.handed_off",
    { to: member.displayName, member_id: member.id, note },
    String(args.actor || "user"),
  );
  return {
    handedTo: member.displayName,
    memberId: member.id,
    ticketId,
    mention,
  };
}

function listSkills() {
  const skills = [];
  const index = workflowSkillIndex();
  if (existsSync(skillsDir)) {
    for (const entry of readdirSync(skillsDir).sort()) {
      if (
        !SKILL_NAME_PATTERN.test(entry) ||
        !existsSync(join(skillsDir, entry, "SKILL.md"))
      )
        continue;
      skills.push(readSkill(entry, index));
    }
  }
  const snapshot = Object.fromEntries(
    skills.map((skill) => [skill.name, skill.hash]),
  );
  return {
    root: toPosix(relative(workspaceRoot, skillsDir)),
    targets: Object.fromEntries(
      Object.entries(SKILL_LINK_TARGETS).map(([agent, target]) => [
        agent,
        existsSync(dirname(target)),
      ]),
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
    .filter(
      (file) =>
        SKILL_TEXT_EXTENSIONS.has(extname(file.path)) &&
        file.size <= SKILL_FILE_LIMIT,
    )
    .map((file) => ({
      path: file.path,
      content: readFileSync(join(dir, file.path), "utf8"),
    }));
  return {
    ...skill,
    content: documents.find((doc) => doc.path === "SKILL.md")?.content || "",
    documents,
    targets: Object.fromEntries(
      Object.entries(SKILL_LINK_TARGETS).map(([agent, target]) => [
        agent,
        existsSync(dirname(target)),
      ]),
    ),
  };
}

function resolveSkillFile(name, relPath) {
  const dir = skillDir(name);
  const cleaned = String(relPath || "")
    .replace(/\\/g, "/")
    .replace(/^\/+/, "");
  if (
    !cleaned ||
    cleaned
      .split("/")
      .some((part) => part === "" || part === "." || part === "..")
  )
    fail(`invalid skill file path: ${relPath || "(empty)"}`);
  if (!SKILL_TEXT_EXTENSIONS.has(extname(cleaned)))
    fail(`only text files can be edited here: ${cleaned}`);
  const full = resolve(dir, cleaned);
  if (!full.startsWith(dir + sep))
    fail(`file is outside the skill directory: ${relPath}`);
  return { full, path: cleaned };
}

function saveSkillFile(name, relPath, content) {
  readSkill(name);
  const target = resolveSkillFile(name, relPath || "SKILL.md");
  if (typeof content !== "string") fail("content must be a string");
  if (Buffer.byteLength(content) > SKILL_FILE_LIMIT)
    fail(`file is larger than ${SKILL_FILE_LIMIT / 1024} KB`);
  if (target.path === "SKILL.md") {
    const { data, present } = parseFrontmatter(content);
    if (!present || !data.name || !data.description)
      fail(
        "SKILL.md must start with frontmatter that sets `name` and `description`",
      );
  }
  mkdirSync(dirname(target.full), { recursive: true });
  writeFileSync(target.full, content);
  return getSkill(name);
}

function deleteSkillFile(name, relPath) {
  readSkill(name);
  const target = resolveSkillFile(name, relPath);
  if (target.path === "SKILL.md")
    fail("SKILL.md cannot be removed; delete the whole skill instead");
  if (!existsSync(target.full)) fail(`file not found: ${target.path}`);
  rmSync(target.full);
  return getSkill(name);
}

// Rewrites only the `workflow:` line of SKILL.md so the rest of the frontmatter and the body stay byte-identical.
function setSkillWorkflow(name, workflow) {
  readSkill(name);
  const wanted =
    workflow === null ||
    workflow === undefined ||
    String(workflow).trim() === ""
      ? null
      : validateWorkflowName(workflow);
  if (wanted) loadWorkflow(wanted);
  const path = join(skillDir(name), "SKILL.md");
  const text = readFileSync(path, "utf8");
  const match = text.match(/^(---\r?\n)([\s\S]*?)(\r?\n---(?:\r?\n|$))/);
  if (!match) fail("SKILL.md has no frontmatter to write the workflow into");
  const lines = match[2]
    .split(/\r?\n/)
    .filter((line) => !/^workflow:\s*/.test(line));
  if (wanted) lines.push(`workflow: ${yamlScalar(wanted)}`);
  writeFileSync(
    path,
    `${match[1]}${lines.join("\n")}${match[3]}${text.slice(match[0].length)}`,
  );
  return getSkill(name);
}

function linkSkill(name, targets) {
  readSkill(name);
  for (const [agent, wanted] of Object.entries(targets || {})) {
    const target = SKILL_LINK_TARGETS[agent];
    if (!target)
      fail(
        `unknown agent: ${agent}. Expected one of: ${Object.keys(SKILL_LINK_TARGETS).join(", ")}`,
      );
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
        fail(
          `${toPosix(relative(workspaceRoot, linkPath))} is not a symlink; remove it manually`,
        );
      unlinkSync(linkPath);
    }
  }
  return getSkill(name);
}

function createSkill(args) {
  const name = validateSkillName(args.name);
  const description = String(args.description || "").trim();
  if (!description)
    fail(
      "a skill needs a one-sentence description; agents use it to judge when the skill fits",
    );
  const dir = skillDir(name);
  if (existsSync(dir)) fail(`skill already exists: ${name}`);
  const title =
    String(args.title || "").trim() ||
    name
      .split("-")
      .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
      .join(" ");
  mkdirSync(dir, { recursive: true });
  if (existsSync(join(skillTemplateDir, "SKILL.md")))
    cpSync(skillTemplateDir, dir, { recursive: true });
  const skillFile = join(dir, "SKILL.md");
  const existing = existsSync(skillFile)
    ? readFileSync(skillFile, "utf8")
    : "---\nname: my-plugin\ndescription: placeholder\n---\n\n# My Plugin\n\nDescribe when this skill applies and the exact steps to follow.\n";
  const body = parseFrontmatter(existing)
    .body.replace(/^#\s+.+$/m, `# ${title}`)
    .replace(/^\n+/, "");
  writeFileSync(
    skillFile,
    `---\nname: ${name}\ndescription: ${yamlScalar(description)}\n---\n\n${body}`,
  );
  const openai = join(dir, "agents", "openai.yaml");
  if (existsSync(openai)) {
    const short =
      description.length > 80 ? `${description.slice(0, 77)}...` : description;
    writeFileSync(
      openai,
      `interface:\n  display_name: ${yamlScalar(title)}\n  short_description: ${yamlScalar(short)}\n`,
    );
  }
  // Link into every agent folder that setup already created so the new skill is discoverable without rerunning setup.
  linkSkill(
    name,
    Object.fromEntries(
      Object.entries(SKILL_LINK_TARGETS).map(([agent, target]) => [
        agent,
        existsSync(dirname(target)),
      ]),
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
  linkSkill(
    name,
    Object.fromEntries(
      Object.keys(SKILL_LINK_TARGETS).map((agent) => [agent, false]),
    ),
  );
  rmSync(skillDir(name), { recursive: true, force: true });
  return { deleted: true, name };
}

// ---------------------------------------------------------------------------
// Workflows: Markdown documents under .agents/workflows/**/*.md. The file is what the agent reads, so it stays
// hand-editable; the graph structure lives in a metadata blockquote under each stage heading and the canvas layout
// in frontmatter. A skill points at the workflow it executes through its own `workflow` frontmatter key.
// ---------------------------------------------------------------------------

function validateWorkflowName(name) {
  const value = String(name || "").trim();
  if (!WORKFLOW_NAME_PATTERN.test(value))
    fail(
      `invalid workflow name: ${name || "(empty)"}. Use lowercase letters, digits, and dashes`,
    );
  return value;
}

function validateNodeKey(value) {
  const key = String(value || "").trim();
  if (!/^[a-z0-9][a-z0-9_-]{0,63}$/.test(key))
    fail(
      `invalid stage key: ${value || "(empty)"}. Use lowercase letters, digits, dashes, or underscores`,
    );
  if (key === END_KEY)
    fail(`"${END_KEY}" is reserved for the end of the workflow`);
  return key;
}

function titleCase(name) {
  return String(name)
    .split("-")
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(" ");
}

function workflowFiles() {
  if (!existsSync(workflowsDir)) return [];
  return walkFiles(workflowsDir)
    .filter((file) => extname(file.path).toLowerCase() === ".md")
    .map((file) => ({
      ...file,
      name: file.path.replace(/\.md$/i, "").split("/").pop(),
    }));
}

function findWorkflowFile(name) {
  return workflowFiles().find((file) => file.name === name) || null;
}

function workflowFilePath(name) {
  return findWorkflowFile(name)?.full || join(workflowsDir, `${name}.md`);
}

function parsePosition(value) {
  const match = String(value || "").match(
    /^\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*$/,
  );
  return match ? { x: Number(match[1]), y: Number(match[2]) } : null;
}

// One `## Heading` per node; the blockquote right under it carries the structure and everything after it is prose.
function parseWorkflowDocument(text, name) {
  const { data, body } = parseFrontmatter(text);
  const lines = body.split(/\r?\n/);
  const layout =
    data.layout && typeof data.layout === "object" ? data.layout : {};
  const nodes = [];
  let title = "";
  let intro = [];
  let current = null;
  let meta = [];
  let inMeta = false;
  const pushNode = () => {
    if (!current) return;
    const inline = {};
    const branches = [];
    for (const line of meta) {
      const item = line.match(
        /^[-*]\s+(?:\*\*(.+?)\*\*|(.+?))\s*(?:→|->)\s*`([^`]+)`\s*$/,
      );
      if (item) {
        branches.push({
          label: (item[1] || item[2] || "").trim(),
          next: item[3].trim(),
        });
        continue;
      }
      for (const pair of line.matchAll(/([A-Za-z_]+):\s*`([^`]*)`/g))
        inline[pair[1].toLowerCase()] = pair[2].trim();
    }
    const key = inline.key || current.slug;
    const type =
      branches.length || inline.type === "branch"
        ? "branch"
        : inline.type === "workflow"
          ? "workflow"
          : "stage";
    nodes.push({
      key,
      title: current.title,
      type,
      gate:
        type === "stage" && STAGE_GATES.includes(inline.gate)
          ? inline.gate
          : "none",
      next: type === "branch" ? null : inline.next || END_KEY,
      branches: type === "branch" ? branches : [],
      // A `workflow` node runs another document: `next` decides whether control comes back here or ends with it.
      workflow:
        type === "workflow" ? String(inline.workflow || "").trim() : null,
      skills: String(inline.skills || "")
        .split(",")
        .map((item) => item.trim())
        .filter(Boolean),
      instructions: current.lines.join("\n").trim(),
      position: parsePosition(layout[key]),
    });
    current = null;
    meta = [];
    inMeta = false;
  };
  for (const line of lines) {
    const heading = line.match(/^##\s+(.+?)\s*$/);
    if (heading) {
      pushNode();
      const heading1 = heading[1].trim();
      current = {
        title: heading1,
        slug:
          heading1
            .toLowerCase()
            .replace(/[^a-z0-9]+/g, "_")
            .replace(/^_+|_+$/g, "")
            .slice(0, 60) || `stage_${nodes.length + 1}`,
        lines: [],
      };
      inMeta = true;
      continue;
    }
    if (!current) {
      const main = line.match(/^#\s+(.+?)\s*$/);
      if (main && !title) title = main[1].trim();
      // The generated "how to read this" blockquote is re-rendered on save, so it never becomes part of the intro.
      else if (title && !line.startsWith(">")) intro.push(line);
      continue;
    }
    if (inMeta && line.startsWith(">")) {
      meta.push(line.replace(/^>\s?/, "").trim());
      continue;
    }
    if (inMeta && !line.trim() && !meta.length) continue;
    inMeta = false;
    current.lines.push(line);
  }
  pushNode();
  return {
    name,
    title: title || titleCase(name),
    description: typeof data.description === "string" ? data.description : "",
    intro: intro.join("\n").trim(),
    default: String(data.default || "") === "true",
    settings: {
      base_branch: String(data.base_branch || "").trim(),
      implementation_scope: String(data.implementation_scope || "").trim(),
    },
    start: String(data.start || nodes[0]?.key || ""),
    nodes,
  };
}

function renderWorkflowDocument(workflow) {
  const positioned = workflow.nodes.filter((node) => node.position);
  const front = [
    "---",
    `name: ${yamlScalar(workflow.name)}`,
    `description: ${yamlScalar(workflow.description || "")}`,
    `default: ${workflow.default ? "true" : "false"}`,
  ];
  for (const key of WORKFLOW_SETTING_KEYS) {
    if (workflow.settings[key])
      front.push(`${key}: ${yamlScalar(workflow.settings[key])}`);
  }
  front.push(`start: ${yamlScalar(workflow.start)}`);
  if (positioned.length) {
    front.push("layout:");
    for (const node of positioned)
      front.push(
        `  ${node.key}: ${Math.round(node.position.x)},${Math.round(node.position.y)}`,
      );
  }
  front.push("---", "");
  const lines = [
    ...front,
    `# ${workflow.title}`,
    "",
    `> ${GENERATED_INTRO(workflow.start)}`,
    "",
  ];
  if (workflow.intro) lines.push(workflow.intro, "");
  for (const node of orderedNodes(workflow)) {
    lines.push(`## ${node.title}`, "");
    if (node.type === "branch") {
      lines.push(
        `> key: \`${node.key}\` · type: \`branch\`${node.skills?.length ? ` · skills: \`${node.skills.join(", ")}\`` : ""}`,
      );
      for (const branch of node.branches)
        lines.push(`> - **${branch.label}** → \`${branch.next}\``);
      lines.push("");
    } else if (node.type === "workflow") {
      const skills = node.skills?.length
        ? ` · skills: \`${node.skills.join(", ")}\``
        : "";
      lines.push(
        `> key: \`${node.key}\` · type: \`workflow\` · workflow: \`${node.workflow}\` · next: \`${node.next || END_KEY}\`${skills}`,
      );
      lines.push(`> ${handoffText(node)}`);
      lines.push("");
    } else {
      const skills = node.skills?.length
        ? ` · skills: \`${node.skills.join(", ")}\``
        : "";
      lines.push(
        `> key: \`${node.key}\` · gate: \`${node.gate}\` · next: \`${node.next || END_KEY}\`${skills}`,
      );
      // Generated lines live inside the blockquote: the parser ignores them, so re-saving never duplicates them.
      if (GATE_TEXT[node.gate]) lines.push(`> ${GATE_TEXT[node.gate]}`);
      lines.push("");
    }
    if (node.instructions) lines.push(node.instructions, "");
  }
  return `${lines.join("\n").trimEnd()}\n`;
}

// Breadth-first from the start node so the document and the list editor read in execution order.
function orderedNodes(workflow) {
  const byKey = new Map(workflow.nodes.map((node) => [node.key, node]));
  const ordered = [];
  const seen = new Set();
  const queue = [workflow.start].filter((key) => byKey.has(key));
  while (queue.length) {
    const key = queue.shift();
    if (seen.has(key)) continue;
    seen.add(key);
    const node = byKey.get(key);
    if (!node) continue;
    ordered.push(node);
    for (const next of nodeTargets(node))
      if (byKey.has(next) && !seen.has(next)) queue.push(next);
  }
  for (const node of workflow.nodes)
    if (!seen.has(node.key)) ordered.push(node);
  return ordered;
}

function nodeTargets(node) {
  return node.type === "branch"
    ? node.branches.map((branch) => branch.next)
    : [node.next].filter(Boolean);
}

function normalizeWorkflow(input, fallbackName) {
  if (!input || typeof input !== "object" || Array.isArray(input))
    fail("workflow must be an object with `name`, `settings`, and `nodes`");
  const name = validateWorkflowName(input.name || fallbackName);
  // Left empty, a setting simply does not apply to this workflow, so the document does not mention it.
  const settings = Object.fromEntries(
    WORKFLOW_SETTING_KEYS.map((key) => [
      key,
      String(input.settings?.[key] ?? "").trim(),
    ]),
  );
  const rawNodes = Array.isArray(input.nodes) ? input.nodes : [];
  if (!rawNodes.length) fail("a workflow needs at least one stage");
  const seen = new Set();
  const nodes = rawNodes.map((node, index) => {
    if (!node || typeof node !== "object")
      fail(`stage ${index + 1} must be an object`);
    const key = validateNodeKey(node.key);
    if (seen.has(key)) fail(`duplicate stage key: ${key}`);
    seen.add(key);
    const type =
      node.type === "branch"
        ? "branch"
        : node.type === "workflow"
          ? "workflow"
          : "stage";
    const title = String(node.title || "").trim();
    if (!title) fail(`stage ${key} needs a title`);
    const position =
      node.position &&
      Number.isFinite(Number(node.position.x)) &&
      Number.isFinite(Number(node.position.y))
        ? { x: Number(node.position.x), y: Number(node.position.y) }
        : null;
    const skills = (
      Array.isArray(node.skills)
        ? node.skills
        : String(node.skills || "").split(",")
    )
      .map((item) => String(item || "").trim())
      .filter(Boolean);
    for (const skill of skills) {
      if (!SKILL_NAME_PATTERN.test(skill))
        fail(`stage ${key} names an invalid skill: ${skill}`);
    }
    if (type === "branch") {
      const branches = (Array.isArray(node.branches) ? node.branches : []).map(
        (branch, branchIndex) => {
          const label = String(branch?.label || "").trim();
          const next = String(branch?.next || "").trim();
          if (!label)
            fail(`branch ${branchIndex + 1} of ${key} needs a condition label`);
          if (!next) fail(`branch "${label}" of ${key} needs a target stage`);
          return { label, next };
        },
      );
      if (branches.length < 2)
        fail(`branch ${key} needs at least two conditions`);
      return {
        key,
        title,
        type,
        gate: "none",
        next: null,
        branches,
        skills,
        workflow: null,
        instructions: String(node.instructions || "")
          .replace(/\r\n/g, "\n")
          .trim(),
        position,
      };
    }
    if (type === "workflow") {
      const target = String(node.workflow || "").trim();
      if (!target)
        fail(`stage ${key} runs another workflow but does not say which one`);
      validateWorkflowName(target);
      if (target === name)
        fail(
          `stage ${key} runs the workflow it belongs to, which would never finish`,
        );
      return {
        key,
        title,
        type,
        gate: "none",
        next: String(node.next || END_KEY).trim() || END_KEY,
        branches: [],
        skills,
        workflow: target,
        instructions: String(node.instructions || "")
          .replace(/\r\n/g, "\n")
          .trim(),
        position,
      };
    }
    const gate =
      node.gate === undefined || node.gate === null || node.gate === ""
        ? "none"
        : String(node.gate);
    if (!STAGE_GATES.includes(gate))
      fail(
        `invalid gate for stage ${key}: ${gate}. Expected one of: ${STAGE_GATES.join(", ")}`,
      );
    return {
      key,
      title,
      type,
      gate,
      next: String(node.next || END_KEY).trim() || END_KEY,
      branches: [],
      skills,
      workflow: null,
      instructions: String(node.instructions || "")
        .replace(/\r\n/g, "\n")
        .trim(),
      position,
    };
  });
  const keys = new Set(nodes.map((node) => node.key));
  for (const node of nodes) {
    for (const target of nodeTargets(node)) {
      if (target !== END_KEY && !keys.has(target))
        fail(
          `stage ${node.key} points at "${target}", which is not a stage in this workflow`,
        );
    }
  }
  const start = String(input.start || nodes[0].key).trim();
  if (!keys.has(start))
    fail(`start stage "${start}" is not one of this workflow's stages`);
  return {
    name,
    title: String(input.title || "").trim() || titleCase(name),
    description: String(input.description || "").trim(),
    intro: String(input.intro || "")
      .replace(/\r\n/g, "\n")
      .trim(),
    default: Boolean(input.default),
    settings,
    start,
    nodes,
  };
}

// Hashed over the nodes sorted by key: the order they appear in the document is presentation, and the same graph
// written in a different order must produce the same version.
function workflowVersion(workflow) {
  return shortHash(
    JSON.stringify({
      settings: workflow.settings,
      start: workflow.start,
      nodes: workflow.nodes
        .map(
          ({
            key,
            title,
            type,
            gate,
            next,
            branches,
            skills,
            workflow,
            instructions,
          }) => ({
            key,
            title,
            type,
            gate,
            next,
            branches,
            skills,
            workflow,
            instructions,
          }),
        )
        .sort((a, b) => a.key.localeCompare(b.key)),
    }),
  );
}

// Reachability decides what actually runs, so a stage left off the path is inert without deleting it.
function analyzeWorkflow(workflow, extra = {}) {
  const keys = new Set(workflow.nodes.map((node) => node.key));
  const reachable = new Set();
  const queue = keys.has(workflow.start) ? [workflow.start] : [];
  while (queue.length) {
    const key = queue.shift();
    if (reachable.has(key)) continue;
    reachable.add(key);
    const node = workflow.nodes.find((item) => item.key === key);
    if (!node) continue;
    for (const target of nodeTargets(node))
      if (target !== END_KEY && keys.has(target) && !reachable.has(target))
        queue.push(target);
  }
  const warnings = [];
  const installed = (() => {
    try {
      return new Set(
        existsSync(skillsDir)
          ? readdirSync(skillsDir).filter((entry) =>
              existsSync(join(skillsDir, entry, "SKILL.md")),
            )
          : [],
      );
    } catch {
      return null;
    }
  })();
  if (!keys.has(workflow.start))
    warnings.push(
      `start stage "${workflow.start}" does not exist; the workflow cannot run`,
    );
  const installedWorkflows = new Set(workflowFiles().map((file) => file.name));
  if (!installedWorkflows.size) installedWorkflows.add(DEFAULT_WORKFLOW_NAME);
  for (const node of workflow.nodes) {
    if (node.type === "workflow") {
      if (!node.workflow)
        warnings.push(
          `stage ${node.key} runs another workflow but does not say which one`,
        );
      else if (node.workflow === workflow.name)
        warnings.push(
          `stage ${node.key} runs the workflow it belongs to, which would never finish`,
        );
      else if (!installedWorkflows.has(node.workflow))
        warnings.push(
          `stage ${node.key} runs the workflow "${node.workflow}", which does not exist`,
        );
    }
    for (const skill of node.skills || []) {
      if (installed && installed.size && !installed.has(skill))
        warnings.push(
          `stage ${node.key} needs the skill "${skill}", which is not installed`,
        );
    }
    for (const target of nodeTargets(node)) {
      if (target !== END_KEY && !keys.has(target))
        warnings.push(
          `stage ${node.key} points at "${target}", which does not exist`,
        );
    }
    if (node.type === "branch" && node.branches.length < 2)
      warnings.push(`branch ${node.key} has fewer than two conditions`);
    if (!reachable.has(node.key))
      warnings.push(
        `stage ${node.key} is never reached from ${workflow.start}`,
      );
  }
  const ordered = orderedNodes(workflow).map((node, index) => ({
    ...node,
    position: node.position,
    order: index + 1,
    reachable: reachable.has(node.key),
  }));
  const gates = {
    approval: ordered.some(
      (node) => node.reachable && node.gate === "approval",
    ),
    local_review: ordered.some(
      (node) => node.reachable && node.gate === "local_review",
    ),
  };
  const result = {
    ...workflow,
    nodes: ordered,
    version: workflowVersion(workflow),
    // The workflows this one hands off to or calls, so a reader can follow the chain without scanning every stage.
    calls: [
      ...new Set(
        ordered
          .filter((node) => node.type === "workflow" && node.workflow)
          .map((node) => node.workflow),
      ),
    ],
    gates,
    warnings,
    gate_options: STAGE_GATES,
    end_key: END_KEY,
    ...extra,
  };
  result.rendered = renderWorkflowDocument(result);
  return result;
}

function builtinWorkflow() {
  return analyzeWorkflow(
    normalizeWorkflow({
      ...BUILTIN_WORKFLOW,
      nodes: BUILTIN_WORKFLOW.nodes.map((node) => ({ ...node })),
    }),
    {
      source: "default",
      path: toPosix(
        relative(
          workspaceRoot,
          join(workflowsDir, `${BUILTIN_WORKFLOW.name}.md`),
        ),
      ),
      updated_at: null,
    },
  );
}

function readWorkflowFile(file) {
  const workflow = parseWorkflowDocument(
    readFileSync(file.full, "utf8"),
    file.name,
  );
  return analyzeWorkflow(workflow, {
    source: "file",
    path: toPosix(relative(workspaceRoot, file.full)),
    updated_at: new Date(file.mtime).toISOString(),
  });
}

function listWorkflows() {
  const files = workflowFiles();
  const workflows = files
    .map(readWorkflowFile)
    .sort((a, b) => a.name.localeCompare(b.name));
  const list = workflows.length ? workflows : [builtinWorkflow()];
  const preferred =
    list.find((workflow) => workflow.default) ||
    list.find((workflow) => workflow.name === DEFAULT_WORKFLOW_NAME) ||
    list[0];
  const collection = {
    root: toPosix(relative(workspaceRoot, workflowsDir)),
    source: workflows.length ? "file" : "default",
    default_workflow: preferred?.name || DEFAULT_WORKFLOW_NAME,
    workflows: list.map((workflow) => ({
      ...workflow,
      default: workflow.name === preferred?.name,
    })),
  };
  // What a ticket on this workflow actually has to satisfy, including the gates of the workflows it hands off to.
  for (const workflow of collection.workflows)
    workflow.effective_gates = effectiveGates(workflow.name, collection);
  return collection;
}

// Every document reachable from this one through `workflow` nodes, the calling one first.
function workflowChain(name, collection) {
  const chain = [];
  const seen = new Set();
  const visit = (current) => {
    if (!current || seen.has(current)) return;
    seen.add(current);
    const workflow = collection.workflows.find((item) => item.name === current);
    if (!workflow) return;
    chain.push(workflow);
    for (const node of workflow.nodes) {
      if (node.type === "workflow" && node.workflow) visit(node.workflow);
    }
  };
  visit(name);
  return chain;
}

function effectiveGates(name, collection) {
  return workflowChain(name, collection).reduce(
    (gates, workflow) => ({
      approval: gates.approval || workflow.gates.approval,
      local_review: gates.local_review || workflow.gates.local_review,
    }),
    { approval: false, local_review: false },
  );
}

function loadWorkflow(name) {
  const collection = listWorkflows();
  const wanted = name
    ? validateWorkflowName(name)
    : collection.default_workflow;
  const workflow = collection.workflows.find((item) => item.name === wanted);
  if (!workflow) {
    if (name)
      fail(
        `workflow not found: ${name}. Available: ${collection.workflows.map((item) => item.name).join(", ")}`,
      );
    return builtinWorkflow();
  }
  return workflow;
}

// The workflow a ticket runs: the one stamped on it, else the skill's, else the workspace default.
function workflowForTicket(ticket) {
  const collection = listWorkflows();
  const wanted = ticket?.workflow_name;
  return (
    collection.workflows.find((item) => item.name === wanted) ||
    collection.workflows.find(
      (item) => item.name === collection.default_workflow,
    ) ||
    builtinWorkflow()
  );
}

function writeWorkflowFile(workflow) {
  mkdirSync(workflowsDir, { recursive: true });
  const path = workflowFilePath(workflow.name);
  writeFileSync(path, renderWorkflowDocument(workflow));
  return path;
}

function saveWorkflow(input, fallbackName) {
  const workflow = normalizeWorkflow(input, fallbackName);
  const existing = workflowFiles();
  // The first save materializes the built-in default too, so a customized workflow never silently replaces it.
  if (!existing.length && workflow.name !== BUILTIN_WORKFLOW.name)
    writeWorkflowFile(normalizeWorkflow(BUILTIN_WORKFLOW));
  writeWorkflowFile(workflow);
  if (workflow.default) clearOtherDefaults(workflow.name);
  return loadWorkflow(workflow.name);
}

function clearOtherDefaults(name) {
  for (const file of workflowFiles()) {
    if (file.name === name) continue;
    const text = readFileSync(file.full, "utf8");
    if (/^default:\s*true\s*$/m.test(text))
      writeFileSync(
        file.full,
        text.replace(/^default:\s*true\s*$/m, "default: false"),
      );
  }
}

function setDefaultWorkflow(name) {
  const workflow = loadWorkflow(name);
  if (workflow.source === "default")
    saveWorkflow({ ...workflow, default: true });
  else {
    const path = workflowFilePath(workflow.name);
    const text = readFileSync(path, "utf8");
    writeFileSync(
      path,
      /^default:\s*\w+\s*$/m.test(text)
        ? text.replace(/^default:\s*\w+\s*$/m, "default: true")
        : text.replace(/^---\s*$/m, "---\ndefault: true"),
    );
    clearOtherDefaults(workflow.name);
  }
  return loadWorkflow(name);
}

function createWorkflow(args) {
  const name = validateWorkflowName(args.name);
  if (findWorkflowFile(name)) fail(`workflow already exists: ${name}`);
  const template = args.copy_from
    ? loadWorkflow(args.copy_from)
    : builtinWorkflow();
  const workflow = {
    ...template,
    name,
    title: String(args.title || "").trim() || titleCase(name),
    description: String(args.description || "").trim() || template.description,
    default: false,
    nodes: template.nodes.map(
      ({
        key,
        title,
        type,
        gate,
        next,
        branches,
        skills,
        workflow,
        instructions,
        position,
      }) => ({
        key,
        title,
        type,
        gate,
        next,
        branches,
        skills,
        workflow,
        instructions,
        position,
      }),
    ),
  };
  return saveWorkflow(workflow);
}

function deleteWorkflow(name) {
  const file = findWorkflowFile(validateWorkflowName(name));
  if (!file) fail(`workflow not found: ${name}`);
  if (workflowFiles().length === 1)
    fail(
      "this is the last workflow; keep at least one so tasks have something to follow",
    );
  rmSync(file.full);
  return { deleted: true, name };
}

// A pre-existing .agents/workflow.json from the JSON-based version becomes a Markdown workflow on first read.
function migrateLegacyWorkflow() {
  if (!existsSync(legacyWorkflowPath) || workflowFiles().length) return;
  try {
    const stored = JSON.parse(readFileSync(legacyWorkflowPath, "utf8"));
    const stages = (Array.isArray(stored.stages) ? stored.stages : []).filter(
      (stage) => stage && stage.enabled !== false,
    );
    if (!stages.length) return;
    const nodes = stages.map((stage, index) => ({
      key: stage.key,
      title:
        stage.title || titleCase(String(stage.key || `stage-${index + 1}`)),
      type: "stage",
      gate: stage.gate || "none",
      next: stages[index + 1]?.key || END_KEY,
      instructions:
        stage.instructions ||
        BUILTIN_WORKFLOW.nodes.find((node) => node.key === stage.key)
          ?.instructions ||
        "",
    }));
    writeWorkflowFile(
      normalizeWorkflow({
        name: DEFAULT_WORKFLOW_NAME,
        settings: stored.settings,
        start: nodes[0].key,
        nodes,
        default: true,
      }),
    );
    rmSync(legacyWorkflowPath);
  } catch (error) {
    console.error(
      `[vibe-kanban] cannot migrate ${toPosix(relative(workspaceRoot, legacyWorkflowPath))}: ${error.message}`,
    );
  }
}

// ---------------------------------------------------------------------------
// Reload: a running task follows the workflow and skills it started with. Only changes the user makes in the Vibe
// Kanban UI count as a reason to reload: those are recorded as workspace revisions, ticket commands warn while a task
// is behind them, and `reload` re-stamps the task once the agent has re-read what changed. Edits from git, an editor,
// or the agent itself change the files without interrupting a task in flight.
// ---------------------------------------------------------------------------

function recordWorkspaceRevision(
  db,
  kind,
  name,
  change,
  summary = "",
  actor = "user",
) {
  db.prepare(
    "INSERT INTO workspace_revisions(kind, name, change, actor, summary, created_at) VALUES (?, ?, ?, ?, ?, ?)",
  ).run(kind, String(name || ""), change, actor, String(summary || ""), now());
}

function setting(db, key, fallback = null) {
  const row = db
    .prepare("SELECT value FROM workspace_settings WHERE key = ?")
    .get(key);
  return row ? row.value : fallback;
}

function setSetting(db, key, value) {
  db.prepare(
    "INSERT INTO workspace_settings(key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
  ).run(key, String(value), now());
}

// Agents load the installed skills when their session starts, so a new, removed, or renamed skill is invisible to an
// already-running session no matter who edited it. This reminder covers that: it counts file edits as well as UI edits,
// and stays until the user says they restarted the agent.
function agentReloadReminder(db) {
  const acknowledged = Number(setting(db, "agent_reload_ack", "0")) || 0;
  const revisions = db
    .prepare("SELECT * FROM workspace_revisions WHERE id > ? ORDER BY id")
    .all(acknowledged);
  const skills = [
    ...new Set(
      revisions
        .filter((revision) => revision.kind === "skill")
        .map((revision) => revision.name),
    ),
  ];
  const workflows = [
    ...new Set(
      revisions
        .filter((revision) => revision.kind === "workflow")
        .map((revision) => revision.name),
    ),
  ];
  // Only the skill roster is baked into a session; workflows are read per command, so they never force a restart.
  const needsRestart = revisions.some(
    (revision) =>
      revision.kind === "skill" &&
      ["created", "deleted"].includes(revision.change),
  );
  return {
    acknowledged_revision: acknowledged,
    latest_revision: latestRevision(db),
    needs_restart: needsRestart,
    skills,
    workflows,
    revisions: revisions.map((revision) => ({
      id: revision.id,
      kind: revision.kind,
      name: revision.name,
      change: revision.change,
      actor: revision.actor,
      summary: revision.summary,
      created_at: revision.created_at,
    })),
  };
}

// A watcher event only says "something under this path changed". Comparing against the roster the server has seen
// tells a new or removed skill (which an already-running agent session cannot see) from an edit to an existing one.
function classifyDiskChange(entry, known) {
  const id = `${entry.kind}:${entry.name}`;
  const exists =
    entry.kind === "workflow"
      ? Boolean(findWorkflowFile(entry.name))
      : existsSync(join(skillsDir, entry.name, "SKILL.md"));
  if (!exists) {
    const change = known.has(id) ? "deleted" : null;
    known.delete(id);
    return change;
  }
  if (known.has(id)) return "updated";
  known.add(id);
  return "created";
}

function knownWorkspaceEntries() {
  const known = new Set(workflowFiles().map((file) => `workflow:${file.name}`));
  if (existsSync(skillsDir)) {
    for (const entry of readdirSync(skillsDir)) {
      if (
        SKILL_NAME_PATTERN.test(entry) &&
        existsSync(join(skillsDir, entry, "SKILL.md"))
      )
        known.add(`skill:${entry}`);
    }
  }
  return known;
}

function latestRevision(db) {
  return Number(
    db
      .prepare("SELECT COALESCE(MAX(id), 0) AS id FROM workspace_revisions")
      .get().id,
  );
}

function revisionLabel(revision) {
  const what =
    revision.kind === "workflow"
      ? `workflow ${revision.name}`
      : `skill ${revision.name}`;
  return `${what} (${revision.change})`;
}

// Revisions a task has not seen: its own workflow, plus every skill, since any skill can be picked at a decision point.
function ticketRevisions(db, ticket) {
  // Revision 0 is a valid stamp: it means the task started before the user had changed anything.
  if (
    ticket.type !== "task" ||
    ticket.workspace_revision === null ||
    ticket.workspace_revision === undefined
  )
    return [];
  return db
    .prepare(
      "SELECT * FROM workspace_revisions WHERE id > ? AND actor = 'user' ORDER BY id",
    )
    .all(Number(ticket.workspace_revision))
    .filter(
      (revision) =>
        revision.kind !== "workflow" ||
        revision.name === (ticket.workflow_name || ""),
    );
}

function ticketDrift(db, ticket) {
  const revisions = ticketRevisions(db, ticket);
  if (!revisions.length) return null;
  return {
    ticket_id: ticket.id,
    title: ticket.title,
    status: ticket.status,
    workflow_name: ticket.workflow_name || null,
    workflow_version: ticket.workflow_version || null,
    revisions: revisions.map((revision) => ({
      id: revision.id,
      kind: revision.kind,
      name: revision.name,
      change: revision.change,
      summary: revision.summary,
      created_at: revision.created_at,
    })),
  };
}

function workspaceDrift(db) {
  return db
    .prepare(
      "SELECT * FROM tickets WHERE type = 'task' AND workspace_revision IS NOT NULL AND status IN ('in_progress', 'hold', 'in_review') ORDER BY updated_at DESC",
    )
    .all()
    .map((ticket) => ticketDrift(db, boolRow(ticket)))
    .filter(Boolean);
}

function stampWorkspace(db, id, workflow) {
  db.prepare(
    "UPDATE tickets SET workflow_name = ?, workflow_version = ?, workspace_revision = ?, updated_at = ? WHERE id = ?",
  ).run(workflow.name, workflow.version, latestRevision(db), now(), Number(id));
}

function warnWorkspaceDrift(db, id) {
  let drift = null;
  try {
    const ticket = db
      .prepare("SELECT * FROM tickets WHERE id = ?")
      .get(Number(id));
    if (!ticket) return;
    drift = ticketDrift(db, boolRow(ticket));
  } catch (error) {
    console.error(
      `[vibe-kanban] cannot check workspace changes: ${error.message}`,
    );
    return;
  }
  if (!drift) return;
  console.error(
    `[vibe-kanban] the user changed the workspace since VK-${Number(id)} started: ${drift.revisions.map(revisionLabel).join("; ")}. ` +
      `Run \`pnpm vk reload ${Number(id)}\`, read what it prints, and follow the current workflow before continuing.`,
  );
}

function reloadWorkspace(db, id, args = {}) {
  const ticket = requireTicket(db, id);
  if (ticket.type !== "task") fail("reload applies to task tickets");
  const revisions = ticketRevisions(db, ticket);
  const workflow = args.workflow
    ? loadWorkflow(args.workflow)
    : workflowForTicket(ticket);
  stampWorkspace(db, id, workflow);
  recordEvent(
    db,
    Number(id),
    "ticket.workspace_reloaded",
    {
      workflow_name: workflow.name,
      workflow_version: workflow.version,
      previous_version: ticket.workflow_version,
      changes: revisions.map(revisionLabel),
      description: eventDescription(args),
    },
    args.actor || "agent",
  );
  return {
    reloaded: true,
    ticket_id: Number(id),
    workflow,
    changes: revisions.map((revision) => ({
      ...revision,
      path:
        revision.kind === "skill"
          ? `${toPosix(relative(workspaceRoot, skillsDir))}/${revision.name}/SKILL.md`
          : toPosix(relative(workspaceRoot, workflowFilePath(revision.name))),
    })),
  };
}

function seedTickets(db) {
  const existing = db
    .prepare(
      "SELECT COUNT(*) AS count FROM tickets WHERE source_type = 'sample'",
    )
    .get();
  if (existing.count > 0) {
    repairSampleHierarchy(db);
    return listTickets(db).filter((ticket) => ticket.source_type === "sample");
  }
  const samples = [
    {
      title: "Rewrite requirement into implementation specification",
      type: "group",
      status: "open",
      raw_requirement:
        "As a coding agent, I need a raw user request to become a clear implementation spec before planning.",
      specification: `# Objective

Rewrite raw requirements into a predictable Markdown implementation specification.

## Context

Agents need a stable document before they inspect the codebase and prepare an execution plan.

## Requirements

- Store the raw requirement.
- Store the rewritten implementation specification.
- Keep source ticket fields optional.

## Acceptance Criteria

- A ticket can be created without source ticket information.
- The specification is visible on the detail page.

## Constraints

- Use SQLite as the source of truth.

## Out of Scope

- Fetching Jira, Linear, or GitHub issues.`,
      execution_plan: `# Execution Plan

- [ ] Store the raw requirement and the rewritten specification on the ticket.
  - source/backend: add the persistence fields.
- [ ] Show the specification where a person reads the ticket.
  - source/frontend: render it on the detail page.`,
    },
    {
      title: "Approve execution plan before implementation starts",
      type: "feature",
      status: "in_review",
      raw_requirement:
        "User must review the generated plan before the agent modifies implementation code.",
      specification: `# Objective

Require explicit user approval before implementation starts.

## Context

Agents may prepare tickets freely, but implementation needs a user-reviewed scope.

## Requirements

- Default user_reviewed to false.
- Block start when the plan is not approved.
- Invalidate approval when the plan changes.

## Acceptance Criteria

- Start fails before approval.
- Start succeeds after approval.
- Updating execution_plan resets user_reviewed to false.`,
      execution_plan: `# Execution Plan

- [ ] Refuse to start a ticket whose plan has not been approved.
  - source/backend: enforce the gate in the start command and the API action, and reset approval when the plan changes.
- [ ] Make the approval state something a person can see and act on.
  - source/frontend: show it on the card and the detail page, with an approve action.`,
    },
    {
      title: "Trace implementation commits on each ticket",
      type: "task",
      status: "hold",
      raw_requirement:
        "Keep enough Git information to understand what was implemented for a ticket.",
      specification: `# Objective

Record branch and commit metadata for implementation traceability.

## Requirements

- Store branch, base commit, and head commit on the ticket.
- Store associated commits with hash, parent, branch, message, author, and timestamp.

## Acceptance Criteria

- Agent can add a commit from CLI.
- Git trace appears in the detail page.`,
      execution_plan: `# Execution Plan

- [ ] Record each implementation commit against its ticket.
  - source/backend: add ticket_commits persistence and the add-commit command.
- [ ] Show the trace on the ticket.
  - source/frontend: render it on the detail page.`,
    },
  ];
  let parentId = null;
  for (const sample of samples) {
    const ticket = createTicket(db, {
      ...sample,
      parent_id: parentId,
      source_type: "sample",
      source_id: sample.type,
    });
    if (sample.status !== "open") {
      db.prepare(
        "UPDATE tickets SET status = ?, updated_at = ? WHERE id = ?",
      ).run(sample.status, now(), ticket.id);
      recordEvent(db, ticket.id, "ticket.status_changed", {
        from: "open",
        to: sample.status,
      });
    }
    parentId = ticket.id;
  }
  return listTickets(db).filter((ticket) => ticket.source_type === "sample");
}

function repairSampleHierarchy(db) {
  const story = db
    .prepare(
      "SELECT id FROM tickets WHERE source_type = 'sample' AND type = 'group' ORDER BY id LIMIT 1",
    )
    .get();
  const useCase = db
    .prepare(
      "SELECT id FROM tickets WHERE source_type = 'sample' AND type = 'feature' ORDER BY id LIMIT 1",
    )
    .get();
  const task = db
    .prepare(
      "SELECT id FROM tickets WHERE source_type = 'sample' AND type = 'task' ORDER BY id LIMIT 1",
    )
    .get();
  if (story && useCase) {
    db.prepare("UPDATE tickets SET parent_id = ? WHERE id = ?").run(
      story.id,
      useCase.id,
    );
  }
  if (useCase && task) {
    db.prepare("UPDATE tickets SET parent_id = ? WHERE id = ?").run(
      useCase.id,
      task.id,
    );
  }
}

function serve(args) {
  return startServer(args, {
    STATUSES,
    TICKET_TYPES,
    KINDS,
    INSTRUCTION_FILES,
    agentsDir,
    workspaceRoot,
    skillRoot,
    openDb,
    dbPath,
    migrateLegacyWorkflow,
    activityAfter,
    knownWorkspaceEntries,
    classifyDiskChange,
    recordWorkspaceRevision,
    now,
    toPosix,
    agentReloadReminder,
    workspaceDrift,
    setSetting,
    setting,
    latestRevision,
    listInstructions,
    saveInstruction,
    listSkills,
    listMarketplaces,
    addMarketplace,
    removeMarketplace,
    browseMarketplace,
    installMarketplaceSkill,
    updateMarketplaceSkill,
    marketplaceProvenance,
    workspaceCode,
    parseJoinCode,
    newPeerSecret,
    hashToken,
    pairPeer,
    listCowork,
    openCowork,
    acceptCowork,
    completeCowork,
    coworkById,
    coworkByToken,
    coworkForTicket,
    mirrorCoworkTicket,
    setCoworkPart,
    addCoworkMessage,
    listCoworkMessages,
    recordCoworkPing,
    recordCoworkPong,
    liveCowork,
    listCoworkParts,
    saveCoworkPart,
    deleteCoworkPart,
    mergeCoworkParts,
    setCoworkPeerState,
    unmetDependencies,
    bumpCoworkRevision,
    approveCoworkPlan,
    adoptCoworkRevision,
    recordCoworkApproval,
    openCoworkWait,
    listCoworkWaits,
    closeCoworkWait,
    settleCoworkWaits,
    dropCowork,
    recordCoworkReceived,
    setCoworkStatus,
    listPeers,
    peerById,
    createPeerInvite,
    listPeerInvites,
    revokePeerInvite,
    acceptPeer,
    savePeer,
    peerByToken,
    recordPeerPong,
    recordPeerPing,
    revokePeer,
    peerUrl,
    ticketScope,
    memberTicketScope,
    useLiteralValues,
    findMentions,
    recordMention,
    listMentions,
    resolveMention,
    readMentions,
    handoffTicket,
    createInvite,
    listInvites,
    revokeInvite,
    redeemInvite,
    listMembers,
    memberById,
    ownerMember,
    touchMember,
    renameMember,
    revokeMember,
    createSkill,
    getSkill,
    saveSkillFile,
    deleteSkillFile,
    linkSkill,
    setSkillWorkflow,
    deleteSkill,
    listWorkflows,
    createWorkflow,
    loadWorkflow,
    saveWorkflow,
    setDefaultWorkflow,
    deleteWorkflow,
    listTickets,
    listActivity,
    smartSearch,
    createTicket,
    ticketWithGuidance,
    deleteTicket,
    approve,
    start,
    transition,
    commentTicket,
    setOpenQuestions,
    localReview,
    updateTicket,
    updateProgress,
    progressLog,
    moveTicket,
    updatePr,
    updatePipeline,
    actionLog,
    reloadWorkspace,
  });
}

export {
  actionLog,
  addCommit,
  addMarketplace,
  approve,
  browseMarketplace,
  installMarketplaceSkill,
  listMarketplaces,
  marketplaceProvenance,
  parseMarketplaceUrl,
  workspaceCode,
  parseJoinCode,
  newPeerSecret,
  hashToken,
  pairPeer,
  listCowork,
  openCowork,
  acceptCowork,
  completeCowork,
  coworkById,
  coworkByToken,
  coworkForTicket,
  mirrorCoworkTicket,
  setCoworkPart,
  addCoworkMessage,
  listCoworkMessages,
  recordCoworkPing,
  recordCoworkPong,
  liveCowork,
  listCoworkParts,
  saveCoworkPart,
  deleteCoworkPart,
  mergeCoworkParts,
  setCoworkPeerState,
  unmetDependencies,
  bumpCoworkRevision,
  approveCoworkPlan,
  adoptCoworkRevision,
  recordCoworkApproval,
  openCoworkWait,
  listCoworkWaits,
  closeCoworkWait,
  settleCoworkWaits,
  dropCowork,
  recordCoworkReceived,
  setCoworkStatus,
  listPeers,
  peerById,
  createPeerInvite,
  listPeerInvites,
  revokePeerInvite,
  acceptPeer,
  savePeer,
  peerByToken,
  recordPeerPong,
  recordPeerPing,
  revokePeer,
  peerUrl,
  ticketScope,
  memberTicketScope,
  useLiteralValues,
  findMentions,
  recordMention,
  listMentions,
  resolveMention,
  readMentions,
  handoffTicket,
  createInvite,
  listInvites,
  revokeInvite,
  redeemInvite,
  listMembers,
  memberById,
  ownerMember,
  touchMember,
  renameMember,
  revokeMember,
  removeMarketplace,
  updateMarketplaceSkill,
  commentTicket,
  createTicket,
  deleteTicket,
  detectKind,
  listActivity,
  listSkills,
  listTickets,
  listWorkflows,
  loadWorkflow,
  localReview,
  migrateLegacyWorkflow,
  moveTicket,
  openDb,
  progressLog,
  readSkill,
  readValue,
  reloadWorkspace,
  saveWorkflow,
  seedTickets,
  serve,
  setOpenQuestions,
  smartSearch,
  start,
  ticketEvents,
  ticketWithGuidance,
  transition,
  updatePipeline,
  updatePr,
  updateProgress,
  updateTicket,
  warnWorkspaceDrift,
};
