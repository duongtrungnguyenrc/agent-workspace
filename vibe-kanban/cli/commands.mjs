import {
  actionLog,
  addCommit,
  addCoworkMessage,
  addMarketplace,
  approve,
  approveCoworkPlan,
  browseMarketplace,
  bumpCoworkRevision,
  commentTicket,
  createInvite,
  createPeerInvite,
  createTicket,
  deleteCoworkPart,
  deleteTicket,
  detectKind,
  handoffTicket,
  installMarketplaceSkill,
  listActivity,
  listCowork,
  listCoworkParts,
  listCoworkWaits,
  listInvites,
  listMarketplaces,
  listMembers,
  listPeerInvites,
  listPeers,
  listSkills,
  listTickets,
  listWorkflows,
  loadWorkflow,
  localReview,
  migrateLegacyWorkflow,
  moveTicket,
  openCoworkWait,
  pairPeer,
  progressLog,
  readSkill,
  readValue,
  reloadWorkspace,
  removeMarketplace,
  renameMember,
  revokeInvite,
  revokeMember,
  revokePeer,
  revokePeerInvite,
  saveCoworkPart,
  saveWorkflow,
  seedTickets,
  setOpenQuestions,
  smartSearch,
  start,
  ticketEvents,
  ticketWithGuidance,
  transition,
  unmetDependencies,
  updateMarketplaceSkill,
  updatePipeline,
  updatePr,
  updateProgress,
  updateTicket,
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
    case "cowork":
      return coworkCommand(db, id, args);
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

/**
 * Working one ticket with another workspace, from the terminal.
 *
 * Every step of the orchestration is here, and that is the point rather than a convenience: an agent the user
 * launched themselves — Claude Code or Codex in their own workspace, with no provider configured in Vibe Kanban
 * — can do the whole thing with these, and the skill tells it which to run. Anything only the interface can do
 * is a step that half the people cannot take.
 */
function coworkCommand(db, action, args) {
  const ticketId = () => {
    const value = Number(args.ticket ?? args._?.[2]);
    if (!Number.isInteger(value)) fail("which ticket? pass --ticket <id>");
    return value;
  };
  const linkFor = (id) => {
    const links = listCowork(db, { ticketId: id }).filter((link) => link.live);
    if (!links.length) fail(`nobody is co-working ticket ${id}`);
    return links;
  };
  const partId = () => {
    const value = String(args.part ?? args._?.[2] ?? "").trim();
    if (!value) fail("which part? pass --part <id>");
    return value;
  };

  switch (String(action || "list")) {
    /** Who is on this ticket, which role each of us has, and where the plan stands. */
    case "list": {
      const id = ticketId();
      return {
        ticket: id,
        links: listCowork(db, { ticketId: id }).map((link) => ({
          id: link.id,
          workspace: link.peerName,
          code: link.peerCode,
          theirRole: link.role === "leader" ? "participant" : "leader",
          yourRole: link.role,
          status: link.status,
          answering: link.online,
          planRevision: link.planRevision,
          theyApproved: link.approvedRevision,
          theirProgress: link.theirState?.progress ?? null,
        })),
      };
    }

    /** The work divided: whose each part is, where it has got to, and what it cannot start before. */
    case "plan": {
      const id = ticketId();
      const parts = [];
      for (const link of listCowork(db, { ticketId: id }))
        for (const part of listCoworkParts(db, { coworkId: link.id }))
          if (!parts.some((item) => item.id === part.id))
            parts.push({ ...part, coworkId: link.id });
      const byId = new Map(parts.map((part) => [part.id, part]));
      return {
        ticket: id,
        revision: listCowork(db, { ticketId: id })[0]?.planRevision ?? 0,
        parts: parts.map((part) => ({
          id: part.id,
          title: part.title,
          owner: part.ownerCode,
          status: part.status,
          progress: part.progress,
          waitingOn: part.dependsOn.map(
            (dep) => byId.get(dep)?.title || dep,
          ),
          ready: part.dependsOn.every(
            (dep) => byId.get(dep)?.status === "done",
          ),
        })),
      };
    }

    case "part": {
      const what = String(args._?.[2] || "").trim();
      const id = ticketId();
      const links = linkFor(id);
      if (what === "add") {
        const made = links.map((link) =>
          saveCoworkPart(db, {
            coworkId: link.id,
            ownerCode: args.owner,
            title: args.title,
            status: args.status,
            dependsOn: String(args.depends || "")
              .split(",")
              .map((value) => value.trim())
              .filter(Boolean),
          }),
        );
        return made[0];
      }
      if (what === "set") {
        const target = partId();
        let saved = null;
        for (const link of links) {
          const current = listCoworkParts(db, { coworkId: link.id }).find(
            (part) => part.id === target,
          );
          if (!current) continue;
          saved = saveCoworkPart(db, {
            ...current,
            coworkId: link.id,
            title: args.title ?? current.title,
            status: args.status ?? current.status,
            progress:
              args.progress === undefined
                ? current.progress
                : Number(args.progress),
            dependsOn:
              args.depends === undefined
                ? current.dependsOn
                : String(args.depends)
                    .split(",")
                    .map((value) => value.trim())
                    .filter(Boolean),
            updatedAt: new Date().toISOString(),
          });
        }
        if (!saved) fail(`part not found: ${target}`);
        return saved;
      }
      if (what === "rm") {
        const target = partId();
        return deleteCoworkPart(db, { id: target, force: Boolean(args.force) });
      }
      return undefined;
    }

    /** Freezing what is on the table so it can be agreed to. Any later edit moves it on again. */
    case "publish": {
      const id = ticketId();
      return linkFor(id).map((link) => bumpCoworkRevision(db, { id: link.id }));
    }

    case "approve": {
      const id = ticketId();
      return linkFor(id).map((link) =>
        approveCoworkPlan(db, { id: link.id, revision: args.revision }),
      );
    }

    /**
     * Parking until something lands.
     *
     * Prints the answer and exits — including when the answer is that it is not coming. An agent running this
     * is waiting correctly; an agent writing its own polling loop is not.
     */
    case "wait": {
      const id = ticketId();
      const links = linkFor(id);
      const waitingOn =
        args.kind === "approval"
          ? [String(args.revision || links[0].planRevision)]
          : args.part
            ? [String(args.part)]
            : unmetDependencies(db, {
                coworkId: links[0].id,
                id: partId(),
              }).map((part) => part.id);
      if (!waitingOn.length)
        return { ready: true, reason: "nothing to wait for" };
      return openCoworkWait(db, {
        ticketId: id,
        coworkId: links[0].id,
        kind: args.kind || "part",
        waitingOn,
        timeoutMs: args.minutes ? Number(args.minutes) * 60_000 : undefined,
      });
    }

    /** Who is parked on what, and since when. */
    case "waits":
      return listCoworkWaits(db, {
        ticketId: ticketId(),
        status: args.all ? undefined : "waiting",
      });

    case "say": {
      const id = ticketId();
      const body = String(args.message ?? args._?.[2] ?? "").trim();
      if (!body) fail("say what?");
      return linkFor(id).map((link) =>
        addCoworkMessage(db, {
          coworkId: link.id,
          origin: "ours",
          kind: args.kind || "note",
          author: args.actor || "agent",
          body,
        }),
      );
    }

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
