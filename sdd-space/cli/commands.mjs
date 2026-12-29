import { dispatchManagedEvent } from "./hook-runtime.mjs";
import { conflictContext, assessConflict, resolveConflict } from "../sdd/runtime/context/conflict-check.mjs";
import {
  actionLog,
  addCommit,
  verifyTicket,
  approve,
  commentTicket,
  createTicket,
  deleteTicket,
  detectKind,
  listActivity,
  listSkills,
  listMarketplaces,
  addMarketplace,
  removeMarketplace,
  browseMarketplace,
  installMarketplaceSkill,
  updateMarketplaceSkill,
  listTickets,
  ticketBrief,
  ticketGraph,
  ticketKnowledgeSearch,
  ticketBranchHistory,
  linkRevision,
  listWorkflows,
  loadWorkflow,
  localReview,
  migrateJsonWorkflow,
  progressLog,
  readSkill,
  readValue,
  reloadWorkspace,
  requestPlanChanges,
  saveWorkflow,
  seedTickets,
  setOpenQuestions,
  smartSearch,
  ticketEvents,
  ticketWithGuidance,
  transition,
  updatePipeline,
  updatePr,
  updateProgress,
  updateTicket,
} from "./domain.mjs";
import {
  assignTicketAgent,
  loadAgentContext,
  moveTicket,
  readAgentEvidence,
  startImplementation,
  ticketAgentHook,
} from "../sdd/runtime/agent-runtime.mjs";
import { runAgentNativeHook } from "./agent-native-hook.mjs";
import { fail } from "./errors.mjs";

const QUIET_BY_DEFAULT = new Set(["progress-log", "local-review", "action-log"]);
const TICKET_MUTATIONS = new Set([
  "update",
  "comment",
  "request-changes",
  "questions",
  "progress",
  "progress-log",
  "hold",
  "local-review",
  "review",
  "close",
  "cancel",
  "move",
  "verify",
  "add-commit",
  "pr",
  "pipeline",
  "action-log",
]);

function runCommand(db, command, id, args) {
  switch (command) {
    case "list":
      return listTickets(db);
    case "smart-search":
      return smartSearch(db, args);
    case "detect-kind":
      return detectKind({ title: readValue(args.query || id || "") });
    case "get":
      return ticketWithGuidance(db, id);
    case "conflict-context":
      return conflictContext(db, Number(id), args);
    case "conflict-resolve":
      return resolveConflict(db, Number(id), args);
    case "conflict-assess":
      return assessConflict(db, Number(id), args);
    case "search-knowledge":
      return ticketKnowledgeSearch(db, id, args);
    case "graph":
      return ticketGraph(db, id);
    case "agent-assign":
      return assignTicketAgent(db, id, args);
    case "agent-evidence":
      return readAgentEvidence(db, id);
    case "agent-native-hook":
      return runAgentNativeHook({ open: db, dispatch: (request) => dispatchManagedEvent(db, request) }, id, args);
    case "agent-hook":
      return ticketAgentHook(db, id, args);
    case "agent-context":
      return loadAgentContext(db, id, args);
    case "brief":
      return ticketBrief(db, id, args);
    case "branch-history":
      return ticketBranchHistory(db, id, args);
    case "link-revision":
      return linkRevision(db, id, args);
    case "create":
      return createTicket(db, args);
    case "update":
      return updateTicket(db, id, args);
    case "delete":
      return deleteTicket(db, id, args);
    case "activity":
      return listActivity(db, args);
    case "approve":
      return approve(db, id, args.actor || "user", args);
    case "comment":
      return commentTicket(db, id, args);
    case "request-changes":
      return requestPlanChanges(db, id, args);
    case "questions":
      return setOpenQuestions(db, id, args);
    case "start":
      return startImplementation(db, id, args);
    case "progress":
      return updateProgress(db, id, args);
    case "progress-log":
      return progressLog(db, id, args);
    case "hold":
      return transition(db, id, "hold", "ticket.status_changed", args);
    case "local-review":
      return localReview(db, id, args);
    case "review":
      return transition(db, id, "in_review", "ticket.review_requested", args);
    case "close":
      return transition(db, id, "closed", "ticket.closed", args);
    case "cancel":
      return transition(db, id, "cancelled", "ticket.status_changed", args);
    case "move":
      return moveTicket(db, id, args.status, args, {
        agent: args.status === "in_progress" && process.env.SDD_AGENT_WORKFLOW === "work",
      });
    case "verify":
      return verifyTicket(db, id, args);
    case "add-commit":
      return addCommit(db, id, args);
    case "pr":
      return updatePr(db, id, args);
    case "pipeline":
      return updatePipeline(db, id, args);
    case "action-log":
      return actionLog(db, id, args);
    case "events":
      return ticketEvents(db, id);
    case "skills":
      return listSkills(args);
    case "marketplace":
      return marketplaceCommand(db, id, args);
    case "workflows":
      return listWorkflows();
    case "workflow":
      return workflowCommand(id, args);
    case "reload":
      return reloadWorkspace(db, id, args);
    case "seed":
      return seedTickets(db);
    default:
      return undefined;
  }
}

/** Skills other people wrote: list the sources, see what they offer, install one, keep it current. */
function marketplaceCommand(db, action, args) {
  switch (String(action || "list")) {
    case "list":
      return listMarketplaces(db);
    case "add":
      return addMarketplace(db, args);
    case "remove":
      return removeMarketplace(db, args);
    case "browse":
      return browseMarketplace(db, args);
    case "install":
      return installMarketplaceSkill(db, args);
    case "update":
      return updateMarketplaceSkill(db, args);
    default:
      return undefined;
  }
}

function workflowCommand(id, args) {
  migrateJsonWorkflow();
  const wanted = args.skill ? readSkill(args.skill).workflow || undefined : id;
  if (args.set === undefined) return loadWorkflow(wanted);
  let input;
  try {
    input = JSON.parse(readValue(args.set));
  } catch (error) {
    fail(`--set expects JSON or @file with JSON: ${error.message}`);
  }
  return saveWorkflow(input, wanted);
}

export { QUIET_BY_DEFAULT, TICKET_MUTATIONS, runCommand };
