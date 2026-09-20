import {
  actionLog,
  addCommit,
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
  listWorkflows,
  loadWorkflow,
  localReview,
  migrateLegacyWorkflow,
  moveTicket,
  progressLog,
  readSkill,
  readValue,
  reloadWorkspace,
  saveWorkflow,
  seedTickets,
  setOpenQuestions,
  smartSearch,
  start,
  ticketEvents,
  ticketWithGuidance,
  transition,
  updatePipeline,
  updatePr,
  updateProgress,
  updateTicket,
  createInvite,
  listInvites,
  revokeInvite,
  listMembers,
  renameMember,
  revokeMember,
  handoffTicket,
  listPeers,
  createPeerInvite,
  listPeerInvites,
  revokePeerInvite,
  pairPeer,
  revokePeer,
} from "./domain.mjs";
import { fail } from "./errors.mjs";

const QUIET_BY_DEFAULT = new Set([
  "progress-log",
  "local-review",
  "action-log",
]);
const TICKET_MUTATIONS = new Set([
  "update",
  "comment",
  "questions",
  "progress",
  "progress-log",
  "hold",
  "local-review",
  "review",
  "close",
  "cancel",
  "move",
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
    case "questions":
      return setOpenQuestions(db, id, args);
    case "start":
      return start(db, id, args);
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
      return moveTicket(db, id, args.status, args);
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
      return listSkills();
    case "marketplace":
      return marketplaceCommand(db, id, args);
    case "invite":
      return inviteCommand(db, id, args);
    case "members":
      return memberCommand(db, id, args);
    case "peers":
      return peerCommand(db, id, args);
    case "handoff":
      return handoffTicket(db, { ...args, ticket_id: id });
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
function peerCommand(db, action, args) {
  switch (String(action || "list")) {
    case "list":
      return { peers: listPeers(db, args), codes: listPeerInvites(db) };
    // The code is in the result and nowhere else: it is stored only as a hash.
    case "invite":
      return createPeerInvite(db, args);
    case "revoke-code":
      return revokePeerInvite(db, args);
    case "pair": {
      // A code carries the address it belongs to, so `--code <url>#<token>` is all anyone has to paste.
      const code = String(args.code || "").trim();
      const cut = code.lastIndexOf("#");
      return pairPeer(db, {
        url: cut > 0 ? code.slice(0, cut) : args.url,
        token: cut > 0 ? code.slice(cut + 1) : args.token,
      });
    }
    case "unpair":
      return revokePeer(db, args);
    default:
      return undefined;
  }
}

function inviteCommand(db, action, args) {
  switch (String(action || "list")) {
    case "list":
      return listInvites(db);
    // The token is in the result and nowhere else: it is not stored, and this is the only time it can be read.
    case "create":
      // `--ticket 12` reads better on a command line than the field name the domain uses.
      return createInvite(db, {
        ...args,
        ticket_id: args.ticket ?? args.ticket_id,
      });
    case "revoke":
      return revokeInvite(db, args);
    default:
      return undefined;
  }
}

function memberCommand(db, action, args) {
  switch (String(action || "list")) {
    case "list":
      return listMembers(db, { includeRevoked: Boolean(args.all) });
    case "rename":
      return renameMember(db, args);
    case "revoke":
      return revokeMember(db, args);
    default:
      return undefined;
  }
}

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
  migrateLegacyWorkflow();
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
