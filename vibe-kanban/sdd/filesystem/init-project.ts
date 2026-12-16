import {
  closeSync,
  mkdirSync,
  openSync,
  realpathSync,
  rmdirSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { stringify } from "yaml";
import {
  compileProjectConfig,
  manifestFile,
} from "../application/project-config.ts";
import type { ProjectManifest } from "../contracts/project-config.ts";

const workflowFile = "workflows/ticket-to-delivery.yaml";
const delivery = {
  schemaVersion: 0,
  id: "ticket-to-delivery",
  revision: 1,
  start: "parse-intent",
  steps: [
    {
      id: "parse-intent",
      action: "parse-intent",
      transitions: [{ to: "discover" }],
    },
    {
      id: "discover",
      action: "discover-context",
      outputs: ["contextBundle"],
      transitions: [
        { to: "proposal", condition: "contextReady" },
        { to: "clarify", condition: "contextConflicted" },
        { to: "blocked" },
      ],
    },
    {
      id: "clarify",
      action: "clarify-context",
      control: { kind: "human_review" },
      consumes: [{ step: "discover", output: "contextBundle" }],
      transitions: [{ to: "discover" }],
    },
    {
      id: "proposal",
      action: "write-proposal",
      knowledgeTools: [
        "space_search",
        "space_get",
        "space_neighbors",
        "space_brief",
        "space_rules_for",
        "artifact_get",
      ],
      consumes: [{ step: "discover", output: "contextBundle" }],
      transitions: [{ to: "approve" }],
    },
    {
      id: "approve",
      action: "review-proposal",
      control: { kind: "human_review" },
      outputs: ["executableTicket"],
      transitions: [
        { to: "execute", condition: "approvalAccepted" },
        { to: "discover", condition: "changesRequested" },
        { to: "blocked" },
      ],
    },
    {
      id: "execute",
      action: "execute-approved-revision",
      consumes: [
        { step: "approve", output: "executableTicket" },
        { step: "discover", output: "contextBundle" },
      ],
      control: {
        kind: "effect",
        capability: "workspace-execute",
        requiresApproval: "approve",
        idempotencyKey: "execute",
        evidence: ["execution-result"],
      },
      timeoutMs: 300000,
      transitions: [{ to: "verify" }],
    },
    {
      id: "verify",
      action: "verify-workspace",
      knowledgeTools: ["artifact_get", "evidence_get"],
      transitions: [
        { to: "review-delivery", condition: "verificationPassed" },
        { to: "discover", condition: "changesRequested" },
        { to: "blocked" },
      ],
    },
    {
      id: "review-delivery",
      action: "review-delivery",
      control: { kind: "human_review" },
      transitions: [
        { to: "deliver", condition: "approvalAccepted" },
        { to: "blocked" },
      ],
    },
    {
      id: "deliver",
      action: "deliver-approved-work",
      control: {
        kind: "effect",
        capability: "git-delivery",
        requiresApproval: "review-delivery",
        idempotencyKey: "deliver",
        evidence: ["delivery-result"],
      },
      transitions: [{ to: "delivered" }],
    },
    { id: "delivered", action: "delivered", terminal: "succeeded" },
    { id: "blocked", action: "blocked", terminal: "held" },
  ],
};

export function initProject(
  root: string,
  project: { id: string; name: string },
  prepareWorkspace: (root: string) => void,
) {
  const workspace = realpathSync(root);
  const directory = join(workspace, ".sdd");
  const starter: ProjectManifest = {
    schemaVersion: 0,
    revision: 1,
    project,
    repositories: [{ id: "main", path: ".", technologyProfile: "default" }],
    technologyProfiles: [{ id: "default", languages: [] }],
    ticketTypes: [
      {
        id: "source",
        artifact: "source_ticket",
        initialState: "imported",
        states: ["imported"],
      },
      {
        id: "proposal",
        artifact: "agent_ticket",
        initialState: "draft",
        states: ["draft", "needs-review", "approved"],
        workflow: delivery.id,
      },
      {
        id: "execution",
        artifact: "executable_ticket",
        initialState: "ready",
        states: ["ready", "executing", "verified", "delivered", "blocked"],
        workflow: delivery.id,
      },
    ],
    workflows: [{ id: delivery.id, file: workflowFile }],
    rules: [],
    invariants: [],
    connectors: [],
    policy: {
      id: "local-policy",
      capabilities: [
        {
          id: "workspace-execute",
          kind: "execute",
          approvalRequired: true,
          actions: ["execute-approved-revision"],
        },
        {
          id: "git-delivery",
          kind: "deliver",
          approvalRequired: true,
          actions: ["deliver-approved-work"],
          repositories: ["main"],
          deliveryPaths: ["."],
        },
      ],
    },
    retrieval: { maxDepth: 2, maxResults: 100, includeInferred: false },
  };
  const result = compileProjectConfig(
    starter,
    new Map([[workflowFile, delivery]]),
  );
  if (!result.bundle) return result;

  // Reserve the target directory so a concurrent init cannot overwrite an
  // existing project. The manifest is written last to publish a complete tree.
  mkdirSync(directory);
  const directories = [directory];
  const files: string[] = [];
  function write(file: string, data: unknown) {
    const path = join(directory, file);
    const fd = openSync(path, "wx");
    files.push(path);
    try {
      writeFileSync(fd, stringify(data));
    } finally {
      closeSync(fd);
    }
  }
  try {
    const workflows = join(directory, "workflows");
    mkdirSync(workflows);
    directories.push(workflows);
    write(workflowFile, delivery);
    prepareWorkspace(workspace);
    write(manifestFile, starter);
  } catch (error) {
    for (const file of files.reverse()) unlinkSync(file);
    for (const folder of directories.reverse()) rmdirSync(folder);
    throw error;
  }
  return result;
}
