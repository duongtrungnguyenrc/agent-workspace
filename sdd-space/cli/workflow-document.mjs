import { createHash } from "node:crypto";
import { fail } from "./errors.mjs";

export const SKILL_NAME_PATTERN = /^[a-z0-9][a-z0-9-]{0,63}$/;

export const STAGE_GATES = ["none", "approval", "local_review", "ask_user"];
export const END_KEY = "end";
const WORKFLOW_NAME_PATTERN = /^[a-z0-9][a-z0-9-]{0,63}$/;
const WORKFLOW_SETTING_KEYS = ["base_branch", "implementation_scope"];
const GENERATED_INTRO = (start) =>
  `Start at \`${start}\` and follow each stage's \`next\`. A branch chooses the next stage from its conditions; \`${END_KEY}\` finishes the task.`;
const handoffText = (node) =>
  node.next && node.next !== END_KEY
    ? `Run the \`${node.workflow}\` workflow (\`pnpm sdd workflow ${node.workflow}\`) with this ticket, then come back and continue at \`${node.next}\`.`
    : `Hand the ticket to the \`${node.workflow}\` workflow (\`pnpm sdd workflow ${node.workflow}\`) and follow it from its start stage. This workflow ends here.`;
const GATE_TEXT = {
  approval: "Gate: stop until the user approves the execution plan; `start` refuses an unapproved task.",
  local_review:
    "Gate: request the local review and stop until the user confirms; `add-commit` and `pr` refuse the task otherwise.",
  ask_user: "Gate: stop and ask the user before continuing past this stage.",
};

function unquote(value) {
  return String(value).replace(/^(["'])(.*)\1$/, "$2");
}

export function parseFrontmatter(text) {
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

export function yamlScalar(value) {
  const text = String(value);
  return /[:#'"\n\\]|^[\s\-?&*!|>%@`{}[\],]|\s$/.test(text) ? JSON.stringify(text) : text;
}

export function shortHash(value) {
  return createHash("sha1").update(value).digest("hex").slice(0, 10);
}

export function validateWorkflowName(name) {
  const value = String(name || "").trim();
  if (!WORKFLOW_NAME_PATTERN.test(value))
    fail(`invalid workflow name: ${name || "(empty)"}. Use lowercase letters, digits, and dashes`);
  return value;
}

function validateNodeKey(value) {
  const key = String(value || "").trim();
  if (!/^[a-z0-9][a-z0-9_-]{0,63}$/.test(key))
    fail(`invalid stage key: ${value || "(empty)"}. Use lowercase letters, digits, dashes, or underscores`);
  if (key === END_KEY) fail(`"${END_KEY}" is reserved for the end of the workflow`);
  return key;
}

export function titleCase(name) {
  return String(name)
    .split("-")
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(" ");
}

function parsePosition(value) {
  const match = String(value || "").match(/^\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*$/);
  return match ? { x: Number(match[1]), y: Number(match[2]) } : null;
}

// One `## Heading` per node; the blockquote right under it carries the structure and everything after it is prose.
export function parseWorkflowDocument(text, name) {
  const { data, body } = parseFrontmatter(text);
  const lines = body.split(/\r?\n/);
  const layout = data.layout && typeof data.layout === "object" ? data.layout : {};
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
      const item = line.match(/^[-*]\s+(?:\*\*(.+?)\*\*|(.+?))\s*(?:→|->)\s*`([^`]+)`\s*$/);
      if (item) {
        branches.push({
          label: (item[1] || item[2] || "").trim(),
          next: item[3].trim(),
        });
        continue;
      }
      for (const pair of line.matchAll(/([A-Za-z_]+):\s*`([^`]*)`/g)) inline[pair[1].toLowerCase()] = pair[2].trim();
    }
    const key = inline.key || current.slug;
    const type =
      branches.length || inline.type === "branch" ? "branch" : inline.type === "workflow" ? "workflow" : "stage";
    nodes.push({
      key,
      title: current.title,
      type,
      gate: type === "stage" && STAGE_GATES.includes(inline.gate) ? inline.gate : "none",
      next: type === "branch" ? null : inline.next || END_KEY,
      branches: type === "branch" ? branches : [],
      // A `workflow` node runs another document: `next` decides whether control comes back here or ends with it.
      workflow: type === "workflow" ? String(inline.workflow || "").trim() : null,
      skills: String(inline.skills || "")
        .split(",")
        .map((item) => item.trim())
        .filter(Boolean),
      ...(inline.capabilities && { capabilities: splitNames(inline.capabilities) }),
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

function splitNames(value) {
  return [
    ...new Set(
      (Array.isArray(value) ? value : String(value ?? "").split(","))
        .map((item) => String(item ?? "").trim())
        .filter(Boolean),
    ),
  ];
}

export function renderWorkflowDocument(workflow) {
  const positioned = workflow.nodes.filter((node) => node.position);
  const front = [
    "---",
    `name: ${yamlScalar(workflow.name)}`,
    `description: ${yamlScalar(workflow.description || "")}`,
    `default: ${workflow.default ? "true" : "false"}`,
  ];
  for (const key of WORKFLOW_SETTING_KEYS) {
    if (workflow.settings[key]) front.push(`${key}: ${yamlScalar(workflow.settings[key])}`);
  }
  front.push(`start: ${yamlScalar(workflow.start)}`);
  if (positioned.length) {
    front.push("layout:");
    for (const node of positioned)
      front.push(`  ${node.key}: ${Math.round(node.position.x)},${Math.round(node.position.y)}`);
  }
  front.push("---", "");
  const lines = [...front, `# ${workflow.title}`, "", `> ${GENERATED_INTRO(workflow.start)}`, ""];
  if (workflow.intro) lines.push(workflow.intro, "");
  for (const node of orderedNodes(workflow)) {
    lines.push(`## ${node.title}`, "");
    const dependencies = ["skills", "capabilities"]
      .filter((key) => node[key]?.length)
      .map((key) => ` · ${key}: \`${node[key].join(", ")}\``)
      .join("");
    if (node.type === "branch") {
      lines.push(`> key: \`${node.key}\` · type: \`branch\`${dependencies}`);
      for (const branch of node.branches) lines.push(`> - **${branch.label}** → \`${branch.next}\``);
      lines.push("");
    } else if (node.type === "workflow") {
      lines.push(
        `> key: \`${node.key}\` · type: \`workflow\` · workflow: \`${node.workflow}\` · next: \`${node.next || END_KEY}\`${dependencies}`,
      );
      lines.push(`> ${handoffText(node)}`);
      lines.push("");
    } else {
      lines.push(`> key: \`${node.key}\` · gate: \`${node.gate}\` · next: \`${node.next || END_KEY}\`${dependencies}`);
      // Generated lines live inside the blockquote: the parser ignores them, so re-saving never duplicates them.
      if (GATE_TEXT[node.gate]) lines.push(`> ${GATE_TEXT[node.gate]}`);
      lines.push("");
    }
    if (node.instructions) lines.push(node.instructions, "");
  }
  return `${lines.join("\n").trimEnd()}\n`;
}

// Breadth-first from the start node so the document and the list editor read in execution order.
export function orderedNodes(workflow) {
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
    for (const next of nodeTargets(node)) if (byKey.has(next) && !seen.has(next)) queue.push(next);
  }
  for (const node of workflow.nodes) if (!seen.has(node.key)) ordered.push(node);
  return ordered;
}

export function nodeTargets(node) {
  return node.type === "branch" ? node.branches.map((branch) => branch.next) : [node.next].filter(Boolean);
}

export function normalizeWorkflow(input, fallbackName) {
  if (!input || typeof input !== "object" || Array.isArray(input))
    fail("workflow must be an object with `name`, `settings`, and `nodes`");
  const name = validateWorkflowName(input.name || fallbackName);
  // Left empty, a setting simply does not apply to this workflow, so the document does not mention it.
  const settings = Object.fromEntries(
    WORKFLOW_SETTING_KEYS.map((key) => [key, String(input.settings?.[key] ?? "").trim()]),
  );
  const rawNodes = Array.isArray(input.nodes) ? input.nodes : [];
  if (!rawNodes.length) fail("a workflow needs at least one stage");
  const seen = new Set();
  const nodes = rawNodes.map((node, index) => {
    if (!node || typeof node !== "object") fail(`stage ${index + 1} must be an object`);
    const key = validateNodeKey(node.key);
    if (seen.has(key)) fail(`duplicate stage key: ${key}`);
    seen.add(key);
    const type = node.type === "branch" ? "branch" : node.type === "workflow" ? "workflow" : "stage";
    const title = String(node.title || "").trim();
    if (!title) fail(`stage ${key} needs a title`);
    const position =
      node.position && Number.isFinite(Number(node.position.x)) && Number.isFinite(Number(node.position.y))
        ? { x: Number(node.position.x), y: Number(node.position.y) }
        : null;
    const skills = (Array.isArray(node.skills) ? node.skills : String(node.skills || "").split(","))
      .map((item) => String(item || "").trim())
      .filter(Boolean);
    for (const skill of skills) {
      if (!SKILL_NAME_PATTERN.test(skill)) fail(`stage ${key} names an invalid skill: ${skill}`);
    }
    const capabilities = splitNames(node.capabilities);
    for (const capability of capabilities) {
      if (!SKILL_NAME_PATTERN.test(capability)) fail(`stage ${key} names an invalid capability: ${capability}`);
    }
    const capabilityField = capabilities.length ? { capabilities } : {};
    if (type === "branch") {
      const branches = (Array.isArray(node.branches) ? node.branches : []).map((branch, branchIndex) => {
        const label = String(branch?.label || "").trim();
        const next = String(branch?.next || "").trim();
        if (!label) fail(`branch ${branchIndex + 1} of ${key} needs a condition label`);
        if (!next) fail(`branch "${label}" of ${key} needs a target stage`);
        return { label, next };
      });
      if (branches.length < 2) fail(`branch ${key} needs at least two conditions`);
      return {
        key,
        title,
        type,
        gate: "none",
        next: null,
        branches,
        skills,
        ...capabilityField,
        workflow: null,
        instructions: String(node.instructions || "")
          .replace(/\r\n/g, "\n")
          .trim(),
        position,
      };
    }
    if (type === "workflow") {
      const target = String(node.workflow || "").trim();
      if (!target) fail(`stage ${key} runs another workflow but does not say which one`);
      validateWorkflowName(target);
      if (target === name) fail(`stage ${key} runs the workflow it belongs to, which would never finish`);
      return {
        key,
        title,
        type,
        gate: "none",
        next: String(node.next || END_KEY).trim() || END_KEY,
        branches: [],
        skills,
        ...capabilityField,
        workflow: target,
        instructions: String(node.instructions || "")
          .replace(/\r\n/g, "\n")
          .trim(),
        position,
      };
    }
    const gate = node.gate === undefined || node.gate === null || node.gate === "" ? "none" : String(node.gate);
    if (!STAGE_GATES.includes(gate))
      fail(`invalid gate for stage ${key}: ${gate}. Expected one of: ${STAGE_GATES.join(", ")}`);
    return {
      key,
      title,
      type,
      gate,
      next: String(node.next || END_KEY).trim() || END_KEY,
      branches: [],
      skills,
      ...capabilityField,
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
        fail(`stage ${node.key} points at "${target}", which is not a stage in this workflow`);
    }
  }
  const start = String(input.start || nodes[0].key).trim();
  if (!keys.has(start)) fail(`start stage "${start}" is not one of this workflow's stages`);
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
export function workflowVersion(workflow) {
  return shortHash(
    JSON.stringify({
      settings: workflow.settings,
      start: workflow.start,
      nodes: workflow.nodes
        .map(({ key, title, type, gate, next, branches, skills, capabilities, workflow, instructions }) => ({
          key,
          title,
          type,
          gate,
          next,
          branches,
          skills,
          ...(capabilities?.length && { capabilities }),
          workflow,
          instructions,
        }))
        .sort((a, b) => a.key.localeCompare(b.key)),
    }),
  );
}
