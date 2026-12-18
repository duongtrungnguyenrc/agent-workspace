import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { parseDocument } from "yaml";
import { SKILL_NAME_PATTERN } from "../cli/workflow-document.mjs";

export function capabilityNames(value) {
  return [
    ...new Set(
      String(value ?? "")
        .split(",")
        .map((name) => name.trim())
        .filter(Boolean),
    ),
  ];
}

function validateName(value, label) {
  if (typeof value !== "string" || !SKILL_NAME_PATTERN.test(value)) throw new Error(`Invalid ${label}: ${value}`);
  return value;
}

function inside(root, path) {
  const rel = relative(root, path);
  return !isAbsolute(rel) && rel !== ".." && !rel.startsWith(`..${sep}`);
}

/** A PROJECTS.md may contain one YAML capability-bindings block. Closest project settings take precedence. */
export function projectCapabilityBindings(workspace, project = ".") {
  if (typeof project !== "string") throw new Error("Project must be a single directory path");
  const root = realpathSync(workspace);
  const directory = realpathSync(resolve(root, project));
  if (!inside(root, directory) || !statSync(directory).isDirectory()) {
    throw new Error("Project must be a directory inside the workspace");
  }
  const directories = [];
  for (let current = directory; ; current = dirname(current)) {
    directories.unshift(current);
    if (current === root) break;
  }
  const bindings = new Map();
  const sources = [];
  for (const current of directories) {
    const file = join(current, "PROJECTS.md");
    if (!existsSync(file)) continue;
    if (!inside(root, realpathSync(file))) throw new Error(`Project instructions are outside the workspace: ${file}`);
    const blocks = [...readFileSync(file, "utf8").matchAll(/^```ya?ml[ \t]*\r?\n([\s\S]*?)^```[ \t]*$/gm)]
      .map((match) => match[1])
      .filter((block) => /^capability-bindings\s*:/m.test(block));
    if (blocks.length > 1) throw new Error(`Multiple capability-bindings blocks in ${file}`);
    if (!blocks.length) continue;
    const document = parseDocument(blocks[0]);
    if (document.errors.length)
      throw new Error(`Invalid capability bindings in ${file}: ${document.errors[0].message}`);
    const value = document.toJS({ maxAliasCount: 0 })?.["capability-bindings"];
    if (!value || typeof value !== "object" || Array.isArray(value))
      throw new Error(`Invalid capability-bindings in ${file}`);
    for (const [category, binding] of Object.entries(value)) {
      validateName(category, "capability");
      if (typeof binding === "string") {
        bindings.set(category, validateName(binding, "provider"));
      } else if (binding && typeof binding === "object" && !Array.isArray(binding)) {
        const prior = bindings.get(category);
        const bySource = new Map(prior instanceof Map ? prior : []);
        for (const [type, provider] of Object.entries(binding)) {
          bySource.set(validateName(type, "source type"), validateName(provider, "provider"));
        }
        bindings.set(category, bySource);
      } else throw new Error(`Invalid binding for ${category} in ${file}`);
    }
    sources.push(relative(root, file));
  }
  return { project: relative(root, directory) || ".", bindings, sources };
}

/** Discovery and selection only. The agent must establish tool readiness using its actual connected environment. */
export function resolveSkillCapability(skills, workspace, options) {
  const capability = validateName(options.capability, "capability");
  const explicitSourceType = options.source_type ? validateName(options.source_type, "source type") : null;
  const explicit = options.provider ? validateName(options.provider, "provider") : null;
  const policy = projectCapabilityBindings(workspace, options.project || ".");
  const binding = policy.bindings.get(capability);
  const sourceType =
    explicitSourceType || (!explicit && binding instanceof Map && binding.size === 1 ? [...binding.keys()][0] : null);
  const configured = typeof binding === "string" ? binding : binding?.get(sourceType);
  const candidates = skills.filter(
    (skill) => skill.capabilities.includes(capability) && (!sourceType || skill.source_types.includes(sourceType)),
  );
  // A source-specific project map needs the caller's source class when it has multiple bindings.
  // Installed adapters alone do not establish which external source the user intended.
  if (!explicit && !sourceType && binding instanceof Map && binding.size > 1) {
    return {
      capability,
      source_type: null,
      project: policy.project,
      binding_sources: policy.sources,
      status: "ambiguous",
      reason: "source-type-required",
      requested_provider: null,
      selected: null,
      candidates: candidates.map(({ name, path, description, capabilities, source_types }) => ({
        name,
        path,
        description,
        capabilities,
        source_types,
      })),
      readiness: "unchecked",
    };
  }
  const requested = explicit || configured;
  let selected = null;
  let status = "unavailable";
  let reason;
  if (requested) {
    selected = candidates.find((skill) => skill.name === requested) || null;
    status = selected ? "selected" : "unavailable";
    reason = selected
      ? explicit
        ? "explicit-provider"
        : "project-binding"
      : "requested-provider-unavailable-or-incompatible";
  } else if (candidates.length === 1) {
    selected = candidates[0];
    status = "selected";
    reason = "sole-candidate";
  } else if (candidates.length > 1) {
    status = "ambiguous";
    reason = "multiple-candidates";
  } else reason = "no-compatible-provider";
  const summarize = ({ name, path, description, capabilities, source_types }) => ({
    name,
    path,
    description,
    capabilities,
    source_types,
  });
  return {
    capability,
    source_type: sourceType,
    project: policy.project,
    binding_sources: policy.sources,
    status,
    reason,
    requested_provider: requested || null,
    selected: selected ? summarize(selected) : null,
    candidates: candidates.map(summarize),
    readiness: "unchecked",
  };
}
