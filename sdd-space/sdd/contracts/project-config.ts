import { z } from "zod";
import { conflictSensitivity } from "./conflict-candidates.ts";
import { id, revision, revisionRef, workflow } from "./v0.ts";
import { repositoryPath as relativePath, verificationCheck } from "./verification.ts";

const label = z.string().trim().min(1).max(240);

const repository = z.strictObject({
  id,
  path: relativePath,
  technologyProfile: id,
  modulePaths: z
    .array(
      z.strictObject({
        module: id,
        path: relativePath,
      }),
    )
    .max(100)
    .optional(),
});

const technologyProfile = z.strictObject({
  id,
  languages: z.array(id).max(20),
  verification: z
    .array(verificationCheck)
    .min(1)
    .max(16)
    .refine((checks) => new Set(checks.map(({ id }) => id)).size === checks.length, "Duplicate verification check ID")
    .optional(),
});

const ticketType = z.strictObject({
  id,
  artifact: z.enum(["source_ticket", "agent_ticket", "executable_ticket"]),
  initialState: id,
  states: z.array(id).min(1).max(40),
  workflow: id.optional(),
});

const workflowEntry = z.strictObject({
  id,
  file: relativePath.refine(
    (value) => /^workflows\/.+\.(?:yaml|yml)$/i.test(value),
    "Use a YAML file under workflows/",
  ),
});

const rule = z.strictObject({
  id,
  description: label,
  ticketTypes: z.array(id).min(1).max(40),
  severity: z.enum(["advisory", "required"]),
});

const invariant = z.strictObject({
  id,
  statement: label,
  rules: z.array(id).min(1).max(40),
  owner: id.optional(),
  rationale: z.string().trim().min(1).max(4_000).optional(),
  verificationMethod: id.optional(),
  waiverMaxHours: z.int().positive().optional(),
  knowledge: revisionRef.optional(),
  scope: z
    .strictObject({
      repositories: z.array(id).min(1).max(32).optional(),
      modules: z.array(id).min(1).max(100).optional(),
      technologyProfiles: z.array(id).min(1).max(32).optional(),
      workItems: z.array(id).min(1).max(100).optional(),
    })
    .optional(),
});

const connector = z.strictObject({
  id,
  kind: z.literal("mcp"),
  transport: z.literal("streamable_http"),
  endpoint: z.url().refine((value) => {
    const url = new URL(value);
    return (
      !url.username &&
      !url.password &&
      !url.search &&
      !url.hash &&
      (url.protocol === "https:" ||
        (url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)))
    );
  }, "Use HTTPS or a loopback HTTP endpoint without inline credentials, query, or fragment"),
  readOnly: z.literal(true),
  credentialRef: id.optional(),
  scope: z.array(id).max(40),
});

const capability = z.strictObject({
  id,
  kind: z.enum(["read", "execute", "deliver"]),
  approvalRequired: z.boolean(),
  actions: z.array(id).min(1).max(64).optional(),
  repositories: z.array(id).min(1).max(32).optional(),
  deliveryPaths: z.array(relativePath).max(100).optional(),
});

export const projectManifest = z.strictObject({
  schemaVersion: z.literal(0),
  revision,
  project: z.strictObject({ id, name: label }),
  repositories: z.array(repository).min(1).max(32),
  technologyProfiles: z.array(technologyProfile).min(1).max(32),
  ticketTypes: z.array(ticketType).min(1).max(32),
  workflows: z.array(workflowEntry).min(1).max(32),
  rules: z.array(rule).max(100).default([]),
  invariants: z.array(invariant).max(100).default([]),
  connectors: z.array(connector).max(32).default([]),
  sourceChangeReviewer: id.optional(),
  conflictSensitivity: conflictSensitivity.optional(),
  policy: z.strictObject({ id, capabilities: z.array(capability).max(100) }),
  retrieval: z.strictObject({
    maxDepth: z.int().min(1).max(10),
    maxResults: z.int().min(1).max(500),
    includeInferred: z.boolean().default(false),
  }),
});

export const projectConfigBundle = z.strictObject({
  manifest: projectManifest,
  workflows: z.array(z.strictObject({ definition: workflow, ref: revisionRef })),
  ref: revisionRef,
});

export type ProjectManifest = z.output<typeof projectManifest>;
export type ProjectConfigBundle = z.output<typeof projectConfigBundle>;
