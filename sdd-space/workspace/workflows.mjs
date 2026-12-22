import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { extname, join, relative } from "node:path";
import { fail } from "../cli/errors.mjs";
import {
  END_KEY,
  STAGE_GATES,
  nodeTargets,
  normalizeWorkflow,
  orderedNodes,
  parseWorkflowDocument,
  renderWorkflowDocument,
  titleCase,
  validateWorkflowName,
  workflowVersion,
} from "../cli/workflow-document.mjs";
import { workspaceRoot, skillsDir, workflowsDir, jsonWorkflowPath, toPosix, walkFiles } from "./paths.mjs";

const DEFAULT_WORKFLOW_NAME = "implementation";
// The workflow that applies while .agents/workflows/ has no file. Saving from the UI writes it out as Markdown.
const BUILTIN_WORKFLOW = {
  name: DEFAULT_WORKFLOW_NAME,
  title: "Implementation",
  description: "Default workflow for turning an approved SDD Space task into a reviewed pull request.",
  default: true,
  settings: { base_branch: "", implementation_scope: "" },
  start: "intake",
  nodes: [
    {
      key: "intake",
      title: "Read the ticket and its source context",
      type: "stage",
      gate: "none",
      next: "explore",
      capabilities: ["requirement-source"],
      instructions:
        "Read the task with `get <id> --json` and its parent feature and group. For an external ticket, resolve `requirement-source` with `pnpm sdd skills --capability requirement-source --source-type <type> --project <path> --json`. Check provider readiness, then store the captured source snapshot and evidence on the work ticket. Ask for the source if access fails and its contents were not supplied.",
    },
    {
      key: "explore",
      title: "Explore the codebase",
      type: "stage",
      gate: "none",
      next: "plan",
      capabilities: ["project-knowledge", "project-memory", "code-exploration"],
      instructions:
        "Call `workspace_config_get({})` to read configured source paths. Resolve project knowledge, available project memory, and code exploration using `pnpm sdd skills --capability <category> --project <path> --json`. Compare their findings with the source requirement. Cite evidence, use targeted reads when permitted if exploration tooling is unavailable, and use `smart-search` for related tickets and likely parents.",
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
          label: "Yes: intent, scope, UX, data contract, integration, or risk is unresolved",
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
        "Call `workspace_config_get({})` and use `config.baseBranch` as the source branch and `config.sources` as the configured source paths. Use the prepare-git-worktrees skill for the repository and configured implementation scope. For a source project, create or reuse the ticket worktree with `pnpm sdd:worktree --ticket SDD-<id> --branch <branch> --source-branch <base> <source/project>`. For the workspace repository, follow the general worktree procedure. Record the worktree path, branch, and base commit on the ticket, then log the checkout step.",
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
        "Resolve the project's delivery capability and verify its repository and credentials. Use its authorized tools to push and create the PR, record the PR, pipeline, and external actions on the ticket, and move the task to `in_review`.",
    },
    {
      key: "close",
      title: "Close",
      type: "stage",
      gate: "none",
      next: END_KEY,
      instructions: "Close the task only when the PR is merged or the user explicitly accepts the implementation.",
    },
  ],
};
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
      if (target !== END_KEY && keys.has(target) && !reachable.has(target)) queue.push(target);
  }
  const warnings = [];
  const installed = (() => {
    try {
      return new Set(
        existsSync(skillsDir)
          ? readdirSync(skillsDir).filter((entry) => existsSync(join(skillsDir, entry, "SKILL.md")))
          : [],
      );
    } catch {
      return null;
    }
  })();
  if (!keys.has(workflow.start))
    warnings.push(`start stage "${workflow.start}" does not exist; the workflow cannot run`);
  const installedWorkflows = new Set(workflowFiles().map((file) => file.name));
  if (!installedWorkflows.size) installedWorkflows.add(DEFAULT_WORKFLOW_NAME);
  for (const node of workflow.nodes) {
    if (node.type === "workflow") {
      if (!node.workflow) warnings.push(`stage ${node.key} runs another workflow but does not say which one`);
      else if (node.workflow === workflow.name)
        warnings.push(`stage ${node.key} runs the workflow it belongs to, which would never finish`);
      else if (!installedWorkflows.has(node.workflow))
        warnings.push(`stage ${node.key} runs the workflow "${node.workflow}", which does not exist`);
    }
    for (const skill of node.skills || []) {
      if (installed && installed.size && !installed.has(skill))
        warnings.push(`stage ${node.key} needs the skill "${skill}", which is not installed`);
    }
    for (const target of nodeTargets(node)) {
      if (target !== END_KEY && !keys.has(target))
        warnings.push(`stage ${node.key} points at "${target}", which does not exist`);
    }
    if (node.type === "branch" && node.branches.length < 2)
      warnings.push(`branch ${node.key} has fewer than two conditions`);
    if (!reachable.has(node.key)) warnings.push(`stage ${node.key} is never reached from ${workflow.start}`);
  }
  const ordered = orderedNodes(workflow).map((node, index) => ({
    ...node,
    position: node.position,
    order: index + 1,
    reachable: reachable.has(node.key),
  }));
  const gates = {
    approval: ordered.some((node) => node.reachable && node.gate === "approval"),
    local_review: ordered.some((node) => node.reachable && node.gate === "local_review"),
  };
  const result = {
    ...workflow,
    nodes: ordered,
    version: workflowVersion(workflow),
    // The workflows this one hands off to or calls, so a reader can follow the chain without scanning every stage.
    calls: [
      ...new Set(ordered.filter((node) => node.type === "workflow" && node.workflow).map((node) => node.workflow)),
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
      path: toPosix(relative(workspaceRoot, join(workflowsDir, `${BUILTIN_WORKFLOW.name}.md`))),
      updated_at: null,
    },
  );
}

function readWorkflowFile(file) {
  const workflow = parseWorkflowDocument(readFileSync(file.full, "utf8"), file.name);
  return analyzeWorkflow(workflow, {
    source: "file",
    path: toPosix(relative(workspaceRoot, file.full)),
    updated_at: new Date(file.mtime).toISOString(),
  });
}

function listWorkflows() {
  const files = workflowFiles();
  const workflows = files.map(readWorkflowFile).sort((a, b) => a.name.localeCompare(b.name));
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
  for (const workflow of collection.workflows) workflow.effective_gates = effectiveGates(workflow.name, collection);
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
  const wanted = name ? validateWorkflowName(name) : collection.default_workflow;
  const workflow = collection.workflows.find((item) => item.name === wanted);
  if (!workflow) {
    if (name)
      fail(`workflow not found: ${name}. Available: ${collection.workflows.map((item) => item.name).join(", ")}`);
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
    collection.workflows.find((item) => item.name === collection.default_workflow) ||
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
      writeFileSync(file.full, text.replace(/^default:\s*true\s*$/m, "default: false"));
  }
}

function setDefaultWorkflow(name) {
  const workflow = loadWorkflow(name);
  if (workflow.source === "default") saveWorkflow({ ...workflow, default: true });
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
  const template = args.copy_from ? loadWorkflow(args.copy_from) : builtinWorkflow();
  const workflow = {
    ...template,
    name,
    title: String(args.title || "").trim() || titleCase(name),
    description: String(args.description || "").trim() || template.description,
    default: false,
    nodes: template.nodes.map(
      ({ key, title, type, gate, next, branches, skills, capabilities, workflow, instructions, position }) => ({
        key,
        title,
        type,
        gate,
        next,
        branches,
        skills,
        capabilities,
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
    fail("this is the last workflow; keep at least one so tasks have something to follow");
  rmSync(file.full);
  return { deleted: true, name };
}

// A pre-existing .agents/workflow.json from the JSON-based version becomes a Markdown workflow on first read.
function migrateJsonWorkflow() {
  if (!existsSync(jsonWorkflowPath) || workflowFiles().length) return;
  try {
    const stored = JSON.parse(readFileSync(jsonWorkflowPath, "utf8"));
    const stages = (Array.isArray(stored.stages) ? stored.stages : []).filter(
      (stage) => stage && stage.enabled !== false,
    );
    if (!stages.length) return;
    const nodes = stages.map((stage, index) => ({
      key: stage.key,
      title: stage.title || titleCase(String(stage.key || `stage-${index + 1}`)),
      type: "stage",
      gate: stage.gate || "none",
      next: stages[index + 1]?.key || END_KEY,
      instructions:
        stage.instructions || BUILTIN_WORKFLOW.nodes.find((node) => node.key === stage.key)?.instructions || "",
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
    rmSync(jsonWorkflowPath);
  } catch (error) {
    console.error(
      `[sdd-space] cannot migrate ${toPosix(relative(workspaceRoot, jsonWorkflowPath))}: ${error.message}`,
    );
  }
}

export {
  DEFAULT_WORKFLOW_NAME,
  workflowFiles,
  findWorkflowFile,
  workflowFilePath,
  workflowChain,
  loadWorkflow,
  workflowForTicket,
  listWorkflows,
  saveWorkflow,
  setDefaultWorkflow,
  createWorkflow,
  deleteWorkflow,
  migrateJsonWorkflow,
};
