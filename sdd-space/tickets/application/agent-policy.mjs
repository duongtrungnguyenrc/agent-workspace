import { lstatSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { fail } from "../../cli/errors.mjs";
import { SKILL_NAME_PATTERN } from "../../cli/workflow-document.mjs";
import { id } from "../../sdd/contracts/v0.ts";
import { repositoryPath, testAssertionId, testCaseId } from "../../sdd/contracts/verification.ts";

const schema = z.strictObject({
  version: z.literal(1),
  require_clean_start: z.boolean().default(false),
  block_unresolved_contradictions: z.boolean().default(false),
  context_max_bytes: z.int().min(1024).max(32768).default(32768),
  context_by_stage: z.boolean().optional(),
  context_skills: z.array(z.string().regex(SKILL_NAME_PATTERN)).optional(),
  tdd: z.strictObject({
    criterionId: id,
    testId: testCaseId,
    expectedRedAssertion: testAssertionId,
    testFiles: z.array(repositoryPath.refine((path) => path !== ".")).min(1).max(100),
  }).optional(),
});

export function readAgentPolicy(checkout) {
  const file = join(checkout, ".sdd-agent-policy.json");
  try {
    const stat = lstatSync(file);
    if (!stat.isFile() || stat.size > 4096) fail("Invalid .sdd-agent-policy.json file");
    return schema.parse(JSON.parse(readFileSync(file, "utf8")));
  } catch (error) {
    if (error.code === "ENOENT") return schema.parse({ version: 1 });
    fail("Invalid .sdd-agent-policy.json. Expected a version 1 policy with supported fields.");
  }
}

export function pinAgentPolicy(db, execution, checkout) {
  const row = db.prepare("SELECT definition FROM ticket_execution_policies WHERE execution_id = ?").get(execution.id);
  if (row) return JSON.parse(row.definition);
  const policy = readAgentPolicy(checkout);
  db.prepare("INSERT INTO ticket_execution_policies (execution_id, definition) VALUES (?, ?)").run(
    execution.id,
    JSON.stringify(policy),
  );
  return policy;
}

export function pinnedAgentPolicy(db, execution) {
  const row = db.prepare("SELECT definition FROM ticket_execution_policies WHERE execution_id = ?").get(execution.id);
  if (!row) fail("Execution policy is missing; call step-resume");
  return JSON.parse(row.definition);
}
