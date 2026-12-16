import {
  compileWorkflow,
  schemaDiagnostics,
  type ConfigDiagnostic,
} from "./compile-workflow.ts";
import { hashJson } from "./content-hash.ts";
import {
  projectManifest,
  type ProjectConfigBundle,
  type ProjectManifest,
} from "../contracts/project-config.ts";
import {
  containsSensitiveKey,
  redactSensitiveValue,
} from "../../server/gateway/security.ts";

export const manifestFile = "project.yaml";

function secretLike(value: unknown): boolean {
  const privateValue = (node: unknown): boolean => {
    if (typeof node === "string") {
      return (
        node !== redactSensitiveValue(node) ||
        /-----BEGIN (?:[A-Z ]+ )?PRIVATE KEY-----|\b(?:gh[pousr]_|github_pat_)[A-Za-z0-9_]{12,}/.test(
          node,
        )
      );
    }
    return (
      !!node &&
      typeof node === "object" &&
      Object.values(node).some(privateValue)
    );
  };
  return containsSensitiveKey(value) || privateValue(value);
}

export function parseProjectManifest(input: unknown): {
  manifest?: ProjectManifest;
  diagnostics: ConfigDiagnostic[];
} {
  if (secretLike(input))
    return {
      diagnostics: [
        {
          file: manifestFile,
          path: [],
          message:
            "Keep secrets in the local vault and use credential references",
        },
      ],
    };
  const parsed = projectManifest.safeParse(input);
  return parsed.success
    ? { manifest: parsed.data, diagnostics: [] }
    : { diagnostics: schemaDiagnostics(manifestFile, parsed.error) };
}

export function compileProjectConfig(
  input: unknown,
  files: ReadonlyMap<string, unknown>,
) {
  const checked = parseProjectManifest(input);
  const diagnostics: ConfigDiagnostic[] = [...checked.diagnostics];
  const manifest = checked.manifest;
  if (!manifest) return { diagnostics };
  const report = (path: ConfigDiagnostic["path"], message: string) =>
    diagnostics.push({ file: manifestFile, path, message });
  function unique(values: readonly { id: string }[], key: string) {
    const seen = new Set<string>();
    values.forEach(({ id }, index) => {
      if (seen.has(id)) report([key, index, "id"], "Duplicate ID");
      seen.add(id);
    });
    return seen;
  }

  const repositoryIds = unique(manifest.repositories, "repositories");
  const profiles = unique(manifest.technologyProfiles, "technologyProfiles");
  const ticketTypes = unique(manifest.ticketTypes, "ticketTypes");
  const workflowIds = unique(manifest.workflows, "workflows");
  const rules = unique(manifest.rules, "rules");
  unique(manifest.invariants, "invariants");
  unique(manifest.connectors, "connectors");
  const capabilities = new Map(
    manifest.policy.capabilities.map((item) => [item.id, item]),
  );
  if (capabilities.size !== manifest.policy.capabilities.length)
    report(["policy", "capabilities"], "Duplicate capability ID");

  manifest.repositories.forEach((repo, index) => {
    if (!profiles.has(repo.technologyProfile))
      report(
        ["repositories", index, "technologyProfile"],
        "Unknown technology profile",
      );
  });
  manifest.ticketTypes.forEach((type, index) => {
    if (!type.states.includes(type.initialState))
      report(["ticketTypes", index, "initialState"], "Unknown initial state");
    if (new Set(type.states).size !== type.states.length)
      report(["ticketTypes", index, "states"], "Duplicate state");
    if (type.workflow && !workflowIds.has(type.workflow))
      report(["ticketTypes", index, "workflow"], "Unknown workflow");
  });
  manifest.rules.forEach((rule, index) =>
    rule.ticketTypes.forEach((type, typeIndex) => {
      if (!ticketTypes.has(type))
        report(
          ["rules", index, "ticketTypes", typeIndex],
          "Unknown ticket type",
        );
    }),
  );
  manifest.invariants.forEach((invariant, index) => {
    invariant.rules.forEach((rule, ruleIndex) => {
      if (!rules.has(rule))
        report(["invariants", index, "rules", ruleIndex], "Unknown rule");
    });
    invariant.scope?.repositories?.forEach((repo, repoIndex) => {
      if (!repositoryIds.has(repo))
        report(
          ["invariants", index, "scope", "repositories", repoIndex],
          "Unknown repository",
        );
    });
    invariant.scope?.technologyProfiles?.forEach((profile, profileIndex) => {
      if (!profiles.has(profile))
        report(
          ["invariants", index, "scope", "technologyProfiles", profileIndex],
          "Unknown technology profile",
        );
    });
  });
  manifest.policy.capabilities.forEach((capability, index) => {
    for (const [repoIndex, repo] of (capability.repositories ?? []).entries()) {
      if (!repositoryIds.has(repo))
        report(
          ["policy", "capabilities", index, "repositories", repoIndex],
          "Unknown repository",
        );
    }
    if (
      capability.kind !== "deliver" &&
      (capability.deliveryPaths || capability.repositories)
    )
      report(
        ["policy", "capabilities", index],
        "Delivery scope is only available to delivery capabilities",
      );
    if (capability.kind !== "read" && !capability.approvalRequired) {
      report(
        ["policy", "capabilities", index, "approvalRequired"],
        "Execution and delivery capabilities require approval",
      );
    }
  });

  const workflows: ProjectConfigBundle["workflows"] = [];
  const visited = new Set<string>();
  manifest.workflows.forEach(({ id, file }, index) => {
    if (visited.has(file))
      report(["workflows", index, "file"], "Duplicate workflow file");
    visited.add(file);
    if (!files.has(file)) {
      report(
        ["workflows", index, "file"],
        "Referenced workflow is unavailable",
      );
      return;
    }
    const input = files.get(file);
    if (secretLike(input)) {
      diagnostics.push({
        file,
        path: [],
        message:
          "Keep secrets in the local vault and use credential references",
      });
      return;
    }
    const { compiled, diagnostics: errors } = compileWorkflow(file, input);
    diagnostics.push(...errors);
    if (!compiled) return;
    if (compiled.definition.id !== id)
      report(
        ["workflows", index, "id"],
        "Manifest ID must match the workflow ID",
      );
    compiled.definition.steps.forEach((step, index) => {
      if (step.control?.kind === "effect") {
        const capability = capabilities.get(step.control.capability);
        if (
          !capability ||
          capability.kind === "read" ||
          !capability.approvalRequired
        ) {
          diagnostics.push({
            file,
            path: ["steps", index, "control", "capability"],
            message: "Effect requires a declared approval-gated capability",
          });
        }
        if (capability?.actions && !capability.actions.includes(step.action)) {
          diagnostics.push({
            file,
            path: ["steps", index, "action"],
            message: "Action is outside the capability executor allow-list",
          });
        }
      }
    });
    workflows.push(compiled);
  });

  if (diagnostics.length) return { diagnostics };
  const body = { manifest, workflows };
  const bundle: ProjectConfigBundle = {
    ...body,
    ref: {
      id: manifest.project.id,
      revision: manifest.revision,
      contentHash: hashJson(body),
    },
  };
  return { bundle, diagnostics };
}
