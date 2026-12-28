import { createHash } from "node:crypto";
import {
  insertContextDelivery,
  insertKnowledgeDelivery,
  insertSkillDelivery,
  insertSourceDelivery,
  listContextDeliveries,
  listKnowledgeDeliveries,
  listSkillDeliveries,
  listSourceDeliveries,
} from "../../persistence/execution-repository.mjs";

export function recordContextDelivery(db, checkpointId, response, requested, budget) {
  insertContextDelivery(db, checkpointId, {
    requested,
    budget,
    bytes: Buffer.byteLength(JSON.stringify(response)),
    revisions: response.context.knowledge.results?.map(({ revision_id }) => revision_id) ?? [],
    omissions: response.omissions ?? [],
  });
}

export function contextDeliveryEvidence(db, executionId) {
  const rows = listContextDeliveries(db, executionId, 101);
  const skills = listSkillDeliveries(db, executionId, 101);
  const sources = listSourceDeliveries(db, executionId, 101);
  const knowledge = listKnowledgeDeliveries(db, executionId, 101);
  return {
    context_deliveries: rows.slice(0, 100).reverse(),
    context_deliveries_truncated: rows.length > 100,
    skill_deliveries: skills.slice(0, 100).reverse(),
    skill_deliveries_truncated: skills.length > 100,
    source_deliveries: sources.slice(0, 100).reverse(),
    source_deliveries_truncated: sources.length > 100,
    knowledge_deliveries: knowledge.slice(0, 100).reverse(),
    knowledge_deliveries_truncated: knowledge.length > 100,
  };
}

export function recordSkillDelivery(db, response) {
  insertSkillDelivery(db, response, Buffer.byteLength(JSON.stringify(response)));
}

export function recordSourceDelivery(db, executionId, response, budget) {
  const revision = createHash("sha256").update(JSON.stringify(response.code)).digest("hex");
  insertSourceDelivery(db, executionId, response, revision, budget, Buffer.byteLength(JSON.stringify(response)));
}

export function recordKnowledgeDelivery(db, executionId, response, budget) {
  insertKnowledgeDelivery(db, executionId, response, budget, Buffer.byteLength(JSON.stringify(response)));
}
