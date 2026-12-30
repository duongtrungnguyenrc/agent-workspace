import { fail } from "../../cli/errors.mjs";
import { repositoryPath } from "../../sdd/contracts/verification.ts";
import { parsePlanSteps } from "./ticket-plan.ts";
import { ticketPlanTdd } from "./ticket-plan-tdd.mjs";

export function parseParallelPlan(executionPlan) {
  if (typeof executionPlan !== "string" || !executionPlan.trim()) fail("Execution plan is required");
  const steps = [];
  for (const line of executionPlan.split(/\r?\n/)) {
    const match = /^- \[ \] (?:([A-Za-z0-9._:-]+)\s+)?(.+)$/.exec(line);
    if (match) {
      const [, stepId, title] = match;
      steps.push({
        step_id: stepId || `step-${steps.length + 1}`,
        title,
        depends_on: [],
        parallel_group: null,
        write_scope: [],
        acceptance_ids: [],
      });
      continue;
    }
    const field = /^\s+- (depends_on|parallel_group|write_scope|acceptance_ids):\s*(.*)$/.exec(line);
    if (!field || !steps.length) continue;
    const [, key, value] = field;
    steps.at(-1)[key] =
      key === "parallel_group"
        ? value.trim() || null
        : value
            .split(",")
            .map((item) => item.trim())
            .filter(Boolean);
  }
  if (!steps.length) fail("Execution plan must contain checklist steps");
  const ids = new Map();
  for (const step of steps) {
    if (ids.has(step.step_id)) fail(`Duplicate execution plan step: ${step.step_id}`);
    ids.set(step.step_id, step);
    if (step.write_scope.some((path) => path.split(/[\\/]/).some((part) => !part || part === "." || part === "..")))
      fail("Invalid write scope");
    if (step.parallel_group && !step.write_scope.length) fail("Parallel steps require an explicit write scope");
  }
  const visited = new Set();
  const visiting = new Set();
  function visit(id) {
    if (visited.has(id)) return;
    if (visiting.has(id)) fail("Dependency cycle in execution plan");
    const step = ids.get(id);
    if (!step) fail("Unknown dependency: " + id);
    visiting.add(id);
    for (const dependency of step.depends_on) visit(dependency);
    visiting.delete(id);
    visited.add(id);
  }
  for (const step of steps) visit(step.step_id);
  const groups = new Map();
  for (const step of steps) {
    if (!step.parallel_group) continue;
    const paths = groups.get(step.parallel_group) ?? [];
    for (const path of step.write_scope) {
      if (paths.some((other) => path === other || path.startsWith(other + "/") || other.startsWith(path + "/")))
        fail("Parallel write scopes overlap");
    }
    groups.set(step.parallel_group, [...paths, ...step.write_scope]);
  }
  return steps;
}

const clearFences = (document) => document.replace(/^ {0,3}(`{3,}|~{3,})[^\n]*\n[\s\S]*?^ {0,3}\1[ \t]*\r?$/gm, "");

const idsIn = (value, prefix) => value.match(new RegExp("\\b" + prefix + "-[A-Za-z0-9]+\\b", "g")) ?? [];

function sections(document) {
  const result = new Map();
  // Fenced examples are content, so their headings cannot satisfy the template.
  const markdown = clearFences(document);
  const headings = [...markdown.matchAll(/^##\s+(.+?)\s*$/gm)];
  for (const [index, heading] of headings.entries()) {
    result.set(
      heading[1].toLowerCase(),
      markdown.slice(heading.index + heading[0].length, headings[index + 1]?.index).trim(),
    );
  }
  return result;
}

function tableRows(section) {
  return (section ?? "")
    .split(/\r?\n/)
    .filter((line) => /^\s*\|/.test(line))
    .map((line) =>
      line
        .trim()
        .replace(/^\||\|$/g, "")
        .split("|")
        .map((cell) => cell.trim().replace(/[`*]/g, "")),
    )
    .slice(2);
}

export function managedPlanIssues(ticket) {
  const issues = [];
  const specificationRevision = ticket.revisions?.findLast((revision) => revision.kind === "specification");
  const planRevision = ticket.revisions?.findLast((revision) => revision.kind === "execution_plan");
  if (ticket.revisions && (!specificationRevision || !planRevision || specificationRevision.id >= planRevision.id))
    issues.push("Save the specification before the execution plan");
  const plan = ticket.execution_plan ?? "";
  const spec = sections(ticket.specification ?? "");
  const planSections = sections(plan);
  const sectionOrder = [...planSections.keys()];
  const requiredSections = ["planning revision", "scenario and contract coverage", "native tdd input"];
  const positions = requiredSections.map((section) => sectionOrder.indexOf(section));
  if (positions.some((position, index) => position < 0 || (index > 0 && position <= positions[index - 1])))
    issues.push(
      "Execution plan / Keep Planning revision, Scenario and contract coverage, and Native TDD input in template order",
    );
  if (
    !/^## Native TDD input[ \t]*\r?\n\s*```sdd-tdd[ \t]*\r?\n[\s\S]*?^ {0,3}```[ \t]*\s*(?![\s\S])/m.test(
      plan.trimEnd(),
    ) ||
    sectionOrder.at(-1) !== "native tdd input"
  )
    issues.push("Execution plan / End Native TDD input with the sdd-tdd block");
  for (const section of ["Product Context", "Objective", "Acceptance Criteria", "Constraints", "Out of Scope"]) {
    if (!spec.get(section.toLowerCase())) issues.push("Specification / " + section + " is required");
  }
  const context = spec.get("product context") ?? "";
  const criteria = new Map();
  const declarations = (spec.get("acceptance criteria") ?? "").matchAll(/^\s*-\s+\*{0,2}(AC-[A-Za-z0-9]+)\b(.+)$/gm);
  for (const [, id, description] of declarations) {
    if (criteria.has(id)) issues.push("Specification / Duplicate criterion " + id);
    const scenarios = idsIn(description, "SCN");
    const contracts = idsIn(description, "CT");
    if (!scenarios.length || !contracts.length || !description.split(":").slice(1).join(":").trim())
      issues.push("Specification / " + id + " requires scenario and contract IDs and an observable outcome");
    for (const reference of [...scenarios, ...contracts]) {
      if (!context.includes(reference))
        issues.push("Specification / Describe or cite " + reference + " in Product Context");
    }
    criteria.set(id, { scenarios, contracts });
  }
  if (!criteria.size) issues.push("Specification / Declare acceptance criteria with stable AC IDs");

  const revision = planSections.get("planning revision");
  const source = ticket.events?.findLast((event) => event.type === "ticket.planning_context_delivered")?.payload;
  const revisionRows = tableRows(revision);
  if (
    !revisionRows.some(
      ([root, branch, sha, local]) =>
        root &&
        branch &&
        /^[a-f0-9]{40}(?:[a-f0-9]{24})?$/.test(sha ?? "") &&
        local &&
        (!source || (root === source.checkout && sha === source.head && (!source.branch || branch === source.branch))),
    )
  ) {
    issues.push(
      "Execution plan / Planning revision requires the inspected repository path, branch, full commit and local changes",
    );
  }
  if (!/^Dependencies:\s*\S.+$/im.test(revision ?? ""))
    issues.push("Execution plan / List ticket dependencies or use Dependencies: None.");

  let steps = [];
  try {
    steps = parseParallelPlan(clearFences(plan));
    const checklist = parsePlanSteps(plan);
    if (checklist.length !== steps.length || checklist.some((step) => step.status !== "pending"))
      issues.push("Execution plan / Declare fresh unchecked checklist steps and track status with the progress tool");
  } catch (error) {
    issues.push("Execution plan / " + error.message);
  }
  const indexed = new Map();
  for (const step of steps) {
    const key = step.step_id.replace(/\.$/, "");
    if (!/^P[1-9]\d*$/.test(key) || indexed.has(key))
      issues.push("Execution plan / Use a unique stable P ID for each step");
    indexed.set(key, step);
    if (
      !step.write_scope.length ||
      step.write_scope.some(
        (path) => path === "." || path.split("/").includes(".git") || !repositoryPath.safeParse(path).success,
      )
    )
      issues.push("Execution plan / " + key + " needs a repository-relative write_scope");
    if (!step.acceptance_ids.length || step.acceptance_ids.some((id) => !criteria.has(id)))
      issues.push("Execution plan / " + key + " needs declared acceptance_ids");
  }
  if (!/^ +-[ \t]+(?:Verify|Run)(?::|\s)/im.test(plan))
    issues.push("Execution plan / Describe verification commands on the checklist");

  const covered = new Set();
  const cases = new Map();
  const definitions = new Map();
  for (const [, body] of clearFences(plan).matchAll(/^ +-[ \t]+Cases:\s*(.+)$/gim)) {
    for (const caseId of idsIn(body, "TDD")) {
      if (definitions.has(caseId)) issues.push("Execution plan / Duplicate verification case " + caseId);
      definitions.set(caseId, body);
    }
  }
  for (const [scenario, acceptance, contracts, checklist, verification] of tableRows(
    planSections.get("scenario and contract coverage"),
  )) {
    const [scenarioId] = idsIn(scenario ?? "", "SCN");
    const criterionIds = idsIn(acceptance ?? "", "AC");
    const contractIds = idsIn(contracts ?? "", "CT");
    const stepIds = checklist?.match(/\bP[1-9]\d*\b/g) ?? [];
    const verificationIds = idsIn(verification ?? "", "TDD");
    if (
      !scenarioId ||
      !criterionIds.length ||
      !contractIds.length ||
      !stepIds.length ||
      !verificationIds.length ||
      stepIds.some((id) => !indexed.has(id)) ||
      verificationIds.some((id) => !definitions.has(id))
    ) {
      issues.push(
        "Execution plan / Coverage row must reference a scenario, criterion, contract, checklist steps and named TDD cases",
      );
      continue;
    }
    for (const id of criterionIds) {
      const criterion = criteria.get(id);
      if (
        !criterion?.scenarios.includes(scenarioId) ||
        !criterion.contracts.every((contract) => contractIds.includes(contract)) ||
        !stepIds.some((key) => indexed.get(key).acceptance_ids.includes(id))
      ) {
        issues.push("Execution plan / Coverage links do not match the specification and steps for " + id);
        continue;
      }
      covered.add(scenarioId + ":" + id);
      const names = cases.get(id) ?? new Set();
      for (const caseId of verificationIds) names.add(caseId);
      cases.set(id, names);
    }
  }
  if (!covered.size) issues.push("Execution plan / Provide a Scenario and contract coverage matrix");
  for (const [id, criterion] of criteria) {
    for (const scenario of criterion.scenarios) {
      if (!covered.has(scenario + ":" + id)) issues.push("Execution plan / Cover " + scenario + " and " + id);
    }
  }
  try {
    const input = ticketPlanTdd(plan);
    if (!input?.command)
      issues.push("Execution plan / Include one complete sdd-tdd block with a native command (argv)");
    if (input && !criteria.has(input.criterionId))
      issues.push("Execution plan / sdd-tdd criterionId must reference a declared acceptance criterion");
    if (
      input &&
      ![...(cases.get(input.criterionId) ?? [])].some((caseId) => definitions.get(caseId).includes(input.testId))
    )
      issues.push("Execution plan / Name the exact sdd-tdd testId under a covered Cases entry");
  } catch (error) {
    issues.push("Execution plan / " + error.message);
  }
  return [...new Set(issues)];
}
