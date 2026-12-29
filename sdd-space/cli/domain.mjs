import { decideDeliveryGate } from "../sdd/runtime/phases/phase4-deliver.mjs";
import { workspaceDatabasePath } from "../workspace/storage.ts";
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { moveTicket, startImplementation as start } from "../sdd/runtime/agent-runtime.mjs";
import { workspaceRoot, agentsDir, skillsDir, toPosix } from "../workspace/paths.mjs";
import {
  findWorkflowFile,
  workflowFiles,
  loadWorkflow,
  listWorkflows,
  saveWorkflow,
  setDefaultWorkflow,
  createWorkflow,
  deleteWorkflow,
  migrateJsonWorkflow,
} from "../workspace/workflows.mjs";

import {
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
} from "../workspace/skills.mjs";
import { recordWorkspaceRevision, setting, setSetting } from "../workspace/settings.mjs";
import { loadWorkspaceConfig } from "../workspace/engine-config.ts";

import {
  STATUSES,
  TICKET_TYPES,
  KINDS,
  detectKind,
  canAutoCloseTicket,
  listTickets,
  branchHistory,
  ticketBrief,
  ticketGraph,
  ticketKnowledgeSearch,
  ticketBranchHistory,
  linkRevision,
  actionLog,
  addCommit,
  verifyTicket,
  approve,
  commentTicket,
  createTicket,
  deleteTicket,
  listActivity,
  activityAfter,
  localReview,
  progressLog,
  reloadWorkspace,
  requestPlanChanges,
  seedTickets,
  setOpenQuestions,
  smartSearch,
  ticketEvents,
  ticketWithGuidance,
  transition,
  updatePipeline,
  updatePr,
  updateProgress,
  updateTicket,
  warnWorkspaceDrift,
  workspaceDrift,
  latestRevision,
} from "../tickets/application/ticket-service.mjs";
import { openWorkspaceDatabase } from "../sdd/persistence/workspace-database.ts";
import { fail } from "./errors.mjs";
import { shortHash, SKILL_NAME_PATTERN } from "./workflow-document.mjs";
import { now, readValue } from "../workspace/command-values.mjs";

const __dirname = dirname(fileURLToPath(import.meta.url));
const skillRoot = resolve(__dirname, "..");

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
    description: "Project-specific commands, boundaries, and repository guidance.",
  },
};
function dbPath() {
  return workspaceDatabasePath(workspaceRoot);
}

function openDb(path = dbPath()) {
  loadWorkspaceConfig(workspaceRoot);
  return openWorkspaceDatabase(path, canAutoCloseTicket);
}

function readInstruction(name) {
  const config = INSTRUCTION_FILES[name];
  if (!config)
    fail(`unknown instruction document: ${name}. Expected one of: ${Object.keys(INSTRUCTION_FILES).join(", ")}`);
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
  if (typeof args.content !== "string") fail("instruction content must be a string");
  if (Buffer.byteLength(args.content) > INSTRUCTION_FILE_LIMIT)
    fail(`instruction file is larger than ${INSTRUCTION_FILE_LIMIT / 1024} KB`);
  if (args.expected_hash !== undefined && String(args.expected_hash) !== current.hash) {
    fail(`${current.path} changed on disk after you opened it; reload before saving`);
  }
  writeFileSync(join(workspaceRoot, current.path), args.content);
  return readInstruction(name);
}

// ---------------------------------------------------------------------------
// Reload: a running task follows the workflow and skills it started with. Only changes the user makes in the Vibe
// Kanban UI count as a reason to reload: those are recorded as workspace revisions, ticket commands warn while a task
// is behind them, and `reload` re-stamps the task once the agent has re-read what changed. Edits from git, an editor,
// or the agent itself change the files without interrupting a task in flight.
// ---------------------------------------------------------------------------

// Agents load the installed skills when their session starts, so a new, removed, or renamed skill is invisible to an
// already-running session no matter who edited it. This reminder covers that: it counts file edits as well as UI edits,
// and stays until the user says they restarted the agent.
function agentReloadReminder(db) {
  const acknowledged = Number(setting(db, "agent_reload_ack", "0")) || 0;
  const revisions = db.prepare("SELECT * FROM workspace_revisions WHERE id > ? ORDER BY id").all(acknowledged);
  const skills = [
    ...new Set(revisions.filter((revision) => revision.kind === "skill").map((revision) => revision.name)),
  ];
  const workflows = [
    ...new Set(revisions.filter((revision) => revision.kind === "workflow").map((revision) => revision.name)),
  ];
  // Only the skill roster is baked into a session; workflows are read per command, so they never force a restart.
  const needsRestart = revisions.some(
    (revision) => revision.kind === "skill" && ["created", "deleted"].includes(revision.change),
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
      if (SKILL_NAME_PATTERN.test(entry) && existsSync(join(skillsDir, entry, "SKILL.md"))) known.add(`skill:${entry}`);
    }
  }
  return known;
}

async function serve(args) {
  const { startServer } = await import("../server/index.ts");
  return startServer(args, {
    decideDeliveryGate,
    STATUSES,
    TICKET_TYPES,
    KINDS,
    INSTRUCTION_FILES,
    agentsDir,
    workspaceRoot,
    skillRoot,
    openDb,
    dbPath,
    migrateJsonWorkflow,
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
    branchHistory,
    ticketBrief,
    ticketGraph,
    ticketKnowledgeSearch,
    ticketBranchHistory,
    linkRevision,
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
    requestPlanChanges,
    updatePr,
    updatePipeline,
    actionLog,
    reloadWorkspace,
  });
}

export {
  actionLog,
  addCommit,
  verifyTicket,
  addMarketplace,
  approve,
  browseMarketplace,
  installMarketplaceSkill,
  listMarketplaces,
  marketplaceProvenance,
  parseMarketplaceUrl,
  removeMarketplace,
  updateMarketplaceSkill,
  commentTicket,
  createTicket,
  deleteTicket,
  detectKind,
  listActivity,
  listSkills,
  listTickets,
  branchHistory,
  ticketBrief,
  ticketGraph,
  ticketKnowledgeSearch,
  ticketBranchHistory,
  linkRevision,
  listWorkflows,
  loadWorkflow,
  localReview,
  migrateJsonWorkflow,
  moveTicket,
  openDb,
  progressLog,
  readSkill,
  readValue,
  reloadWorkspace,
  requestPlanChanges,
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
