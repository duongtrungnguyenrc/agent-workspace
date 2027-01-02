import { PolicyDenial } from "./policy-denial.mjs";

const phaseTools = Object.freeze({
  intake: new Set([
    "query_engine_state",
    "query_knowledge_graph",
    "read_code_mcp",
    "ask_user",
    "workspace_config_get",
    "continuation-decision",
  ]),
  sdd: new Set([
    "query_knowledge_graph",
    "read_code_mcp",
    "ask_user",
    "create_ticket",
    "workflow_group_create",
    "workflow_plan_validate",
    "link_epic_group",
    "write_spec",
    "write_plan",
    "planning",
    "write-plan",
    "conflict",
    "workspace_config_get",
    "continuation-decision",
  ]),
  tdd: new Set([
    "read_file",
    "edit",
    "edit_file",
    "run_test",
    "run-tdd",
    "verify",
    "local-commit",
    "start-implementation",
    "update-step",
    "subagent_start",
    "subagent_stop",
    "workflow_parallel_prepare",
    "workflow_run_reopen_sdd",
    "workflow_parallel_execute",
    "workflow_parallel_integrate",
    "progress_log",
    "continuation-decision",
  ]),
  deliver: new Set([
    "local_review",
    "git_commit",
    "create_pr",
    "pr_review",
    "merge_pr",
    "cleanup_worktree",
    "continuation-decision",
  ]),
  completed: new Set(),
});

export function allowedToolsForPhase(phase) {
  return [...(phaseTools[phase] || [])].sort();
}

export function assertToolAllowed(phase, tool) {
  if (!phaseTools[phase]?.has(tool))
    throw new PolicyDenial("tool-phase-denied", `Tool ${tool} is not permitted during ${phase}`);
  return true;
}

export function assemblePhaseContext(phase, staticBase, dynamicPhaseContext = {}) {
  return { staticBase, dynamicPhaseContext, allowedTools: allowedToolsForPhase(phase) };
}
