import { fail } from "../../../cli/errors.mjs";
import { boundedAgentContext } from "./agent-context-budget.mjs";

export const assignmentContextCategories = ["task", "knowledge", "source", "capability"];

export function parseAssignmentContextCategories(value) {
  if (value === undefined) return undefined;
  const categories = typeof value === "string" ? value.split(",") : value;
  if (
    !Array.isArray(categories) ||
    categories.length < 1 ||
    categories.length > assignmentContextCategories.length ||
    categories.some((category) => !assignmentContextCategories.includes(category))
  ) {
    fail(`Assignment context categories must be selected from: ${assignmentContextCategories.join(", ")}`);
  }
  return new Set(categories);
}

export function projectAssignmentContext(result, budget, categories) {
  const { context } = result;
  // Budget trimming follows this order, regardless of category selection.
  const fields = [
    ["code.diff", context.code, "diff", "source"],
    ["ticket.execution_plan_excerpt", context.ticket, "execution_plan_excerpt", "task"],
    ["ticket.specification_excerpt", context.ticket, "specification_excerpt", "task"],
    ["knowledge.results", context.knowledge, "results", "knowledge"],
    ["plugins", result, "plugins", "capability"],
    ["policy", result, "policy"],
    ["code.content", context.code, "content", "source"],
    ["assignment.scope", result.assignment, "scope"],
  ];
  if (categories) {
    for (const [name, record, field, category] of [
      ...fields,
      ["knowledge.query", context.knowledge, "query", "knowledge"],
    ]) {
      if (category && !categories.has(category) && Object.hasOwn(record, field)) {
        delete record[field];
        (result.omissions ??= []).push(name);
      }
    }
  }
  return boundedAgentContext(result, budget, 1024, fields);
}
