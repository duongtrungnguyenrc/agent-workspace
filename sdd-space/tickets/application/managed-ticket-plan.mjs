import { fail } from "../../cli/errors.mjs";
import { nativeTddPlan, repositoryPath } from "../../sdd/contracts/verification.ts";
import { featureTaskPlan, integratedVerificationPlan } from "../../sdd/contracts/workflow-artifacts.ts";
import { discoverTrackedProjects, inConfiguredSource, readTrackedGitFile } from "../../sdd/filesystem/git-delivery.ts";
import { parsePlanSteps } from "./ticket-plan.ts";
import { ticketPlanTdd } from "./ticket-plan-tdd.mjs";
import { findTicket } from "../persistence/ticket-read.mjs";
import { excerptText } from "../persistence/ticket-versions.ts";

export function parseParallelPlan(executionPlan, layout) {
  if (typeof executionPlan !== "string" || !executionPlan.trim()) fail("Execution plan is required");
  const steps = [];
  for (const line of clearFences(executionPlan).split(/\r?\n/)) {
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
    const field =
      /^\s+- (depends_on|parallel_group|write_scope|acceptance_ids|project|project_evidence|rule_ids|provides|consumes|native_tdd):\s*(.*)$/.exec(
        line,
      );
    if (!field || !steps.length) continue;
    const [, key, value] = field;
    if (!layout && ["project", "project_evidence", "rule_ids", "provides", "consumes", "native_tdd"].includes(key))
      continue;
    if (key === "native_tdd") {
      const step = steps.at(-1);
      try {
        step.native_tdd = nativeTddPlan.parse(JSON.parse(value));
      } catch {
        fail(`${step.step_id} needs valid native_tdd JSON with a command, case, Red assertion and test files`);
      }
    } else {
      steps.at(-1)[key] =
        key === "parallel_group" || key === "project"
          ? value.trim() || null
          : value
              .split(",")
              .map((item) => item.trim())
              .filter(Boolean);
    }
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

const inPath = (path, root) => path === root || path.startsWith(root + "/");

export function managedSubprojectLayout(ticket, config, root) {
  const source = ticket.events?.findLast((event) => event.type === "ticket.planning_context_delivered")?.payload;
  if (!source?.head || !inConfiguredSource(config.sources, source.checkout)) return undefined;
  const declared = new Map();
  const plan = ticket.execution_plan ?? "";
  if (plan && /^\s+- project_evidence:/m.test(plan)) {
    for (const step of parseParallelPlan(plan, true)) {
      if (step.project && step.project !== "." && step.project_evidence?.length)
        declared.set(step.project, step.project_evidence);
    }
  }
  const layout = discoverTrackedProjects(root, source.checkout, source.head, declared);
  if (declared.size || /^\s+- project:/m.test(plan)) return layout;
  if (layout.projects.length > 1 && plan) {
    const scope = parseParallelPlan(plan).flatMap((step) => step.write_scope);
    const owners = new Set(
      scope.map(
        (path) =>
          layout.projects.filter((project) => inPath(path, project)).sort((a, b) => b.length - a.length)[0] ?? ".",
      ),
    );
    if (
      owners.size > 1 ||
      scope.some((path) => layout.projects.some((project) => project !== path && inPath(project, path)))
    )
      return layout;
    return undefined;
  }
  return layout.projects.length > 1 ? layout : undefined;
}

function subprojectIssues(steps, layout, criteria, integration) {
  const issues = [];
  const owners = new Map();
  const byId = new Map(steps.map((step) => [step.step_id, step]));
  const prerequisites = new Map();
  function dependencies(step) {
    if (!prerequisites.has(step.step_id)) {
      prerequisites.set(step.step_id, new Set(step.depends_on.flatMap((id) => [id, ...dependencies(byId.get(id))])));
    }
    return prerequisites.get(step.step_id);
  }

  for (const step of steps) {
    const { step_id, project, rule_ids, native_tdd, write_scope = [] } = step;
    const roots = project === "." ? layout.coordinator_scope : [project];
    const children =
      project === "."
        ? layout.projects
        : layout.projects.filter((root) => project && root !== project && inPath(root, project));
    if (project !== "." && !layout.projects.includes(project)) {
      issues.push(`${step_id} needs a declared project root`);
    } else if (
      write_scope.some(
        (path) =>
          (roots && !roots.some((root) => inPath(path, root))) ||
          [...children, ...(layout.gitlinks ?? [])].some((root) => inPath(path, root) || inPath(root, path)),
      )
    ) {
      issues.push(`${step_id} write_scope must stay within ${project}`);
    }
    if (!rule_ids?.length) issues.push(`${step_id} needs project rule_ids`);
    if (!native_tdd || !step.acceptance_ids.includes(native_tdd.criterionId))
      issues.push(`${step_id} needs native_tdd for one of its acceptance_ids`);

    const contracts = new Set(step.acceptance_ids.flatMap((id) => criteria.get(id)?.contracts ?? []));
    for (const contract of [...(step.provides ?? []), ...(step.consumes ?? [])]) {
      if (!contracts.has(contract)) issues.push(`${step_id} references an undeclared contract ${contract}`);
    }
    for (const contract of step.provides ?? []) {
      if (owners.has(contract) || integration?.external_contracts?.some((pin) => pin.contract === contract))
        issues.push(`${contract} must have one producing step or external provider`);
      else owners.set(contract, step_id);
    }
  }
  for (const step of steps) {
    for (const contract of step.consumes ?? []) {
      const owner = owners.get(contract);
      if (!owner && !integration?.external_contracts?.some((pin) => pin.contract === contract))
        issues.push(`${step.step_id} needs a producing step for ${contract}`);
      else if (owner && !dependencies(step).has(owner))
        issues.push(`${step.step_id} consumes ${contract} and must depend on ${owner}`);
    }
  }
  return issues;
}

const clearFences = (document) => document.replace(/^ {0,3}(`{3,}|~{3,})[^\n]*\n[\s\S]*?^ {0,3}\1[ \t]*\r?$/gm, "");

export function readIntegratedVerification(plan) {
  const blocks = [...plan.matchAll(/^ {0,3}```sdd-integration[ \t]*\r?\n([\s\S]*?)^ {0,3}```[ \t]*\r?$/gm)];
  const starts = [...plan.matchAll(/^ {0,3}```sdd-integration[ \t]*\r?$/gm)];
  if (!starts.length) return undefined;
  if (starts.length !== 1 || blocks.length !== 1) fail("Use one complete sdd-integration block");
  return integratedVerificationPlan.parse(JSON.parse(blocks[0][1]));
}

export function readFeatureTaskPlan(plan) {
  const starts = [...plan.matchAll(/^ {0,3}```sdd-task[ \t]*\r?$/gm)];
  if (!starts.length) return undefined;
  const blocks = [...plan.matchAll(/^ {0,3}```sdd-task[ \t]*\r?\n([\s\S]*?)^ {0,3}```[ \t]*\r?$/gm)];
  if (starts.length !== 1 || blocks.length !== 1) fail("Use one complete sdd-task block");
  return featureTaskPlan.parse(JSON.parse(blocks[0][1]));
}

export function requireFeatureTaskRevisions(db, spec) {
  if (!spec.feature) return;
  const feature = findTicket(db, spec.feature.ticket_id);
  if (feature?.type !== "feature" || feature.knowledge_revisions[0]?.revision_id !== spec.feature.knowledge_revision_id)
    fail("The feature specification changed. Reopen SDD to pin the current revision.");
  for (const step of spec.plan_steps) {
    const task = findTicket(db, step.ticket_id);
    if (
      !task ||
      task.parent_id !== feature.id ||
      task.type !== "task" ||
      ["hold", "closed", "cancelled"].includes(task.status) ||
      !task.user_reviewed ||
      task.approved_revision_id !== step.plan_revision_id ||
      task.approved_knowledge_revision_id !== step.knowledge_revision_id ||
      task.knowledge_revisions[0]?.revision_id !== step.knowledge_revision_id
    )
      fail(`SDD-${step.ticket_id} changed or is no longer approved. Reopen SDD.`);
  }
  return feature;
}

export function scopedFeatureContext(feature, step) {
  const specification = sections(feature.specification);
  const select = (section, ids) =>
    [...(specification.get(section) ?? "").matchAll(/^\s*-\s+((?:\*\*)?((?:AC|CT)-[A-Za-z0-9]+)\b[^\r\n]*)$/gm)]
      .filter(([, , id]) => ids.includes(id))
      .slice(0, 12)
      .map(([, line]) => excerptText(line, 500));
  return {
    ticket_id: feature.id,
    knowledge_revision_id: feature.knowledge_revisions[0].revision_id,
    acceptance: select("acceptance criteria", step.acceptance_ids),
    contracts: select("contracts", [...(step.provides ?? []), ...(step.consumes ?? [])]),
  };
}

export function resolvedExternalContracts(root, checkout, commit, pins) {
  return pins.map((pin) => {
    const provider = readTrackedGitFile(root, pin.repository, pin.commit, pin.provider_path);
    const consumer = readTrackedGitFile(root, checkout, commit, pin.consumer_path);
    if (pin.mode === "artifact" ? !provider.equals(consumer) : consumer.toString("utf8").trim() !== pin.commit)
      fail(`${pin.contract} does not resolve the approved provider revision in the candidate`);
    return { contract: pin.contract, commit: pin.commit, ticket_id: pin.ticket_id };
  });
}

function featureTasks(db, coordinator, source, integration, approvals, root) {
  const feature = findTicket(db, coordinator.parent_id);
  if (feature?.type !== "feature" || !feature.specification.trim() || !feature.knowledge_revisions[0])
    fail("Select a parent feature with a current specification");
  const featureRevision = feature.knowledge_revisions[0].revision_id;
  const ids = integration.tasks;
  if (new Set(ids).size !== ids.length || ids.includes(coordinator.id))
    fail("Use distinct sibling implementation task IDs");
  const issues = [];
  const declarations = new Map();
  for (const [, id, description] of (sections(feature.specification).get("acceptance criteria") ?? "").matchAll(
    /^\s*-\s+\*{0,2}(AC-[A-Za-z0-9]+)\b(.+)$/gm,
  ))
    declarations.set(id, { contracts: idsIn(description, "CT") });
  const tasks = [];
  const declared = new Map();
  for (const id of ids) {
    const ticket = findTicket(db, id);
    if (
      ticket?.type !== "task" ||
      ticket.parent_id !== feature.id ||
      ["cancelled", "closed", "hold"].includes(ticket.status)
    )
      fail(`SDD-${id} must be an active task under SDD-${feature.id}`);
    const task = readFeatureTaskPlan(ticket.execution_plan);
    const native = ticketPlanTdd(ticket.execution_plan);
    const revision = ticket.revisions.findLast(({ kind }) => kind === "execution_plan");
    const knowledge = ticket.knowledge_revisions[0]?.revision_id;
    if (!task || !native?.command || !revision || !knowledge || !parsePlanSteps(ticket.execution_plan).length)
      fail(`SDD-${id} needs a task plan, checklist and native TDD input`);
    if (
      task.feature_revision_id !== featureRevision ||
      task.repository !== source?.checkout ||
      task.base_commit !== source?.head
    )
      fail(
        `SDD-${id} must pin the current feature revision and planned Git root. Use a linked run for another Git root`,
      );
    if (!task.acceptance_ids.every((id) => declarations.has(id)))
      fail(`SDD-${id} must reference feature acceptance IDs`);
    if (
      approvals.sdd_review &&
      (!ticket.user_reviewed ||
        ticket.approved_revision_id !== revision.id ||
        ticket.approved_knowledge_revision_id !== knowledge)
    )
      issues.push(`SDD-${id} requires approval of its current task plan`);
    if (task.project_evidence?.length && task.project !== ".") declared.set(task.project, task.project_evidence);
    tasks.push({
      step_id: "SDD-" + id,
      ticket_id: id,
      plan_revision_id: revision.id,
      knowledge_revision_id: knowledge,
      title: ticket.title,
      project: task.project,
      write_scope: task.write_scope,
      acceptance_ids: task.acceptance_ids,
      rule_ids: task.rule_ids,
      provides: task.provides ?? [],
      consumes: task.consumes ?? [],
      depends_on: (task.depends_on ?? []).map((dependency) => "SDD-" + dependency),
      parallel_group: null,
      native_tdd: native,
    });
  }
  const layout = discoverTrackedProjects(root, source.checkout, source.head, declared);
  const byId = new Map(tasks.map((task) => [task.step_id, task]));
  const complete = new Set();
  const pending = new Set();
  function check(task) {
    if (!task) fail("A task dependency is missing from the feature integration plan");
    if (pending.has(task.step_id)) fail("Feature task dependencies contain a cycle");
    if (complete.has(task.step_id)) return;
    pending.add(task.step_id);
    task.depends_on.forEach((id) => check(byId.get(id)));
    pending.delete(task.step_id);
    complete.add(task.step_id);
  }
  tasks.forEach(check);
  issues.push(...subprojectIssues(tasks, layout, declarations, integration));
  return { tasks, layout, feature: { ticket_id: feature.id, knowledge_revision_id: featureRevision }, issues };
}

export function externalContractIssues(db, ticket, source, sources, pins = [], root, tasks = []) {
  const link = db.prepare(`
    SELECT 1 FROM ticket_revision_links l
    JOIN ticket_knowledge_revisions p ON p.id = :provider
    WHERE p.ticket_id = :ticket
      AND ((l.link_type = 'supported_by' AND l.from_revision_id = :consumer AND l.to_revision_id = p.id)
        OR (l.link_type = 'blocks' AND l.from_revision_id = p.id AND l.to_revision_id = :consumer))
  `);
  const artifact = db.prepare(`
    SELECT 1 FROM workflow_runs run
    JOIN workflow_run_artifacts report ON report.run_id = run.id AND report.kind = 'tdd_report'
    JOIN workflow_run_artifacts spec ON spec.run_id = run.id AND spec.kind = 'spec_artifact'
    WHERE run.phase IN ('deliver', 'completed') AND report.id = (
        SELECT id FROM workflow_run_artifacts WHERE run_id = run.id AND kind = 'tdd_report' ORDER BY rowid DESC LIMIT 1
      )
      AND json_extract(report.payload_json, '$.commit') = ?
      AND json_extract(report.payload_json, '$.worktree.repository') = ?
      AND EXISTS (SELECT 1 FROM json_each(report.source_refs_json) WHERE value = 'artifact:' || spec.id)
      AND (
        (run.ticket_id = ? AND json_extract(spec.payload_json, '$.knowledge_revision_id') = ?)
        OR (
          EXISTS (SELECT 1 FROM json_each(report.payload_json, '$.task_ids') WHERE value = ?)
          AND EXISTS (SELECT 1 FROM json_each(spec.payload_json, '$.plan_steps')
            WHERE json_extract(value, '$.ticket_id') = ? AND json_extract(value, '$.knowledge_revision_id') = ?)
        )
      )
  `);
  const issues = [];
  for (const pin of pins) {
    if (
      !source ||
      pin.ticket_id === ticket.id ||
      pin.repository === source ||
      !inConfiguredSource(sources, pin.repository)
    ) {
      issues.push(`${pin.contract} needs a separate configured Git root and provider ticket`);
      continue;
    }
    const consumers = tasks
      .filter((task) => task.consumes.includes(pin.contract))
      .map((task) => task.knowledge_revision_id);
    const targets = consumers.length ? consumers : [ticket.knowledge_revisions[0]?.revision_id ?? null];
    if (
      !targets.every((consumer) => link.get({ ticket: pin.ticket_id, provider: pin.knowledge_revision_id, consumer }))
    ) {
      issues.push(`Use a linked provider ticket revision for ${pin.contract}`);
      continue;
    }
    if (
      !artifact.get(
        pin.commit,
        pin.repository,
        pin.ticket_id,
        pin.knowledge_revision_id,
        pin.ticket_id,
        pin.ticket_id,
        pin.knowledge_revision_id,
      )
    ) {
      issues.push(`${pin.contract} requires the linked provider's verified commit`);
      continue;
    }
    try {
      readTrackedGitFile(root, pin.repository, pin.commit, pin.provider_path);
    } catch {
      issues.push(`${pin.contract} requires a tracked provider artifact at the pinned commit`);
    }
  }
  return issues;
}

export function requireCurrentExternalContracts(db, ticket, spec, sources, root) {
  const pins = spec?.integration?.external_contracts ?? [];
  if (!pins.length) return pins;
  const issues = externalContractIssues(
    db,
    ticket,
    spec.worktree.repository,
    sources,
    pins,
    root,
    spec.feature ? spec.plan_steps : [],
  );
  if (issues.length) fail(issues.join("\n"));
  return pins;
}

export function managedWorkflowPlan(db, ticket, config, root) {
  const specification = ticket.specification ?? "";
  let layout;
  let routing;
  let integration;
  const issues = [];
  try {
    layout = managedSubprojectLayout(ticket, config, root);
    integration = readIntegratedVerification(ticket.execution_plan ?? "");
    if (integration?.tasks) {
      const source = ticket.events?.findLast(({ type }) => type === "ticket.planning_context_delivered")?.payload;
      if (!source?.head || !inConfiguredSource(config.sources, source.checkout))
        fail("Plan the feature integration from a configured source");
      routing = featureTasks(db, ticket, source, integration, config.approvals, root);
      layout = routing.layout;
      issues.push(...routing.issues);
    }
  } catch (error) {
    issues.push("Execution plan / Source or integration evidence is invalid: " + error.message);
  }
  if (routing) {
    if (!parsePlanSteps(ticket.execution_plan).length) issues.push("Declare the coordinator's integration checklist");
    try {
      if (!ticketPlanTdd(ticket.execution_plan)?.command)
        issues.push("Pin a native verifier in the coordinator's sdd-tdd block");
    } catch (error) {
      issues.push(error.message);
    }
  } else {
    issues.push(...managedPlanIssues(ticket, layout, integration));
    if (layout && ticket.parent?.type === "feature")
      issues.push("List the feature's implementation task tickets in the integration plan");
  }
  if (layout && !integration) issues.push("Execution plan / Subproject work requires sdd-integration verification");
  if (integration && !issues.length) {
    const checks = integration.checks;
    if (new Set(checks.map(({ id }) => id)).size !== checks.length)
      issues.push("Execution plan / Integration check IDs must be unique");
    for (const kind of ["contract", "feature"]) {
      if (!checks.some((check) => check.kind === kind)) issues.push(`Execution plan / Missing ${kind} verification`);
    }
    const steps = routing?.tasks ?? parseParallelPlan(ticket.execution_plan, layout);
    const affected = new Set(layout ? steps.map((step) => step.project).filter((project) => project !== ".") : ["."]);
    for (const project of affected)
      if (!checks.some((check) => check.kind === "regression" && (check.project ?? ".") === project))
        issues.push(`Execution plan / Missing regression verification for ${project}`);
    const source = ticket.events?.findLast((event) => event.type === "ticket.planning_context_delivered")?.payload
      ?.checkout;
    const pins = integration.external_contracts ?? [];
    if (new Set(pins.map(({ contract }) => contract)).size !== pins.length)
      issues.push("Execution plan / External contract IDs must be unique");
    for (const pin of pins)
      if (!idsIn(specification, "CT").includes(pin.contract))
        issues.push(`Execution plan / Declare external contract ${pin.contract} in the specification`);
    issues.push(...externalContractIssues(db, ticket, source, config.sources, pins, root, routing?.tasks));
  }
  return { issues, layout, integration, tasks: routing?.tasks, feature: routing?.feature };
}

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

export function managedPlanIssues(ticket, layout, integration) {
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
    steps = parseParallelPlan(plan, layout);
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
  if (layout) issues.push(...subprojectIssues(steps, layout, criteria, integration));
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
