import { createHash } from "node:crypto";
import {
  agentTicket,
  contextBundle,
  contextSession,
} from "../sdd/contracts/v0.ts";

const ref = (id, revision = 1) => ({
  id,
  revision,
  contentHash: createHash("sha256").update(`${id}:${revision}`).digest("hex"),
});
const workItem = ref("synthetic-work");
const entry = {
  ref: ref("synthetic-constraint"),
  citations: [
    { snapshot: ref("synthetic-source"), locator: "fixture#constraint" },
  ],
  relationshipPath: [ref("synthetic-relationship")],
  selectionReason: "constraint",
};
const bundle = contextBundle.parse({
  schemaVersion: 0,
  ref: ref("synthetic-bundle"),
  workItem,
  mandatory: [entry],
  relevant: [],
  historical: [],
  potentialConflicts: [],
  missing: [],
});
const context = contextSession.parse({
  schemaVersion: 0,
  id: "synthetic-session",
  bundle: bundle.ref,
  runId: "synthetic-run",
  startedAt: "2026-12-15T00:00:00.000Z",
});
export const envelope = JSON.stringify({ context, bundle });
export const draft = (revision) =>
  agentTicket.parse({
    schemaVersion: 0,
    kind: "agent_ticket",
    ref: ref("synthetic-draft", revision),
    workItem,
    solution:
      revision === 1 ? "Initial proposal" : "Proposal after local feedback",
    citations: entry.citations,
    repositoryObservations: [],
    graphReferences: entry.relationshipPath,
    assumptions: [],
    conflicts: [],
    risks: [],
    acceptanceCriteria: ["Preserve the mandatory citation"],
    verificationPlan: ["Check the synthetic fixture"],
    executionPlan: ["Wait for a human review"],
  });

export function includesText(node, text) {
  if (typeof node === "string") return node.includes(text);
  return (
    !!node &&
    typeof node === "object" &&
    Object.values(node).some((value) => includesText(value, text))
  );
}
