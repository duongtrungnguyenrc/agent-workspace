import { randomUUID } from "node:crypto";
import { spawnSync } from "node:child_process";
import { createServer } from "node:http";
import { basename, join, resolve } from "node:path";
import express from "express";
import { Server as SocketServer } from "socket.io";
import { createApiRouter } from "./api.ts";
import { configureHttp, handleHttpError } from "./http.ts";
import { createCoworkMirror } from "./cowork-mirror.ts";
import { createCoworkWaits } from "./cowork-waits.ts";
import { createRebinder } from "./rebind.ts";
import { createTunnelService } from "./tunnel/service.ts";
import { createProviderInstaller } from "./tunnel/install.ts";
import { createDiscoveryService, lanUrl } from "./discovery/service.ts";
import { createPeerService } from "./peers/service.ts";
import { createPeerRouter } from "./peers/router.ts";
import { watchWorkspaceFiles } from "./watchers.ts";
import { readNetworkConfig, resolveServerHost } from "./security/config.ts";
import { createSecurity } from "./security/index.ts";
import { createProviderRegistry } from "./gateway/providers/service.ts";
import { createProviderRouter } from "./gateway/providers/router.ts";
import { createGatewayPersistence } from "./gateway/persistence/service.ts";
import { createGatewayPersistenceRouter } from "./gateway/persistence/router.ts";
import { createRuntimeManager } from "./gateway/runtimes/service.ts";
import { createRuntimeRouter } from "./gateway/runtimes/router.ts";
import { createRoutingService } from "./gateway/routing/service.ts";
import { createRoutingRouter } from "./gateway/routing/router.ts";
import { createProxyService } from "./gateway/proxy/service.ts";
import { createProxyRouter } from "./gateway/proxy/router.ts";
import { createDispatchService } from "./gateway/dispatch/service.ts";
import { createDispatchRouter } from "./gateway/dispatch/router.ts";
import { createOperationsService } from "./gateway/operations/service.ts";
import { createOperationsRouter } from "./gateway/operations/router.ts";
import { createAssistService } from "./assist/service.ts";
import { createAssistRouter } from "./assist/router.ts";
import {
  division,
  election,
  runDigest,
  triage,
} from "./assist/features.ts";
import { createEmbeddingIndex } from "./assist/embeddings.ts";
import { logger } from "./logging.ts";

export function startServer(
  args: Record<string, any>,
  deps: Record<string, any>,
) {
  // A request body is not a command line: `@something` in it is text, never a file to read off this machine.
  deps.useLiteralValues?.();

  const db = deps.openDb();
  const initialNetworkConfig = readNetworkConfig(db, deps.setting);
  let host = resolveServerHost(args.host, initialNetworkConfig);
  // An explicit --host is the operator's decision and is not overridden by a switch in the interface.
  const hostIsPinned = Boolean(args.host);
  const port = Number(args.port || 8765);
  deps.migrateLegacyWorkflow();
  const databasePath = deps.dbPath();
  const dist = join(resolve(deps.skillRoot, "assets"), "dist");
  let lastEventId = Number(
    db.prepare("SELECT COALESCE(MAX(id), 0) AS id FROM ticket_events").get().id,
  );
  let io: SocketServer;

  const emitNewEvents = (source: string) => {
    try {
      for (const event of deps.activityAfter(db, lastEventId)) {
        lastEventId = event.id;
        io.emit("tickets:changed", {
          ...event,
          source,
          updated_at: event.created_at,
        });
      }
    } catch (error) {
      logger.error("event poll failed", {
        source,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  };

  const suppressed = new Map<string, number>();
  const known = deps.knownWorkspaceEntries();
  const emitWorkspace = (kind: string, source: string) =>
    io.emit("workspace:changed", { kind, source, at: deps.now() });
  const notifyWorkspace = (kind: string, name?: string) => {
    const prefix =
      kind === "workflow"
        ? "workflow"
        : kind === "instructions"
          ? "instruction"
          : "skill";
    if (name) suppressed.set(`${prefix}:${name}`, Date.now() + 1500);
    if (kind !== "instructions") {
      known.clear();
      for (const id of deps.knownWorkspaceEntries()) known.add(id);
    }
    emitWorkspace(kind, "api");
  };

  const app = express();
  // The previous HTTP layer parsed every request body as JSON regardless of Content-Type.
  app.use(express.json({ limit: "1mb", type: "*/*" }));
  app.use((req, _res, next) => {
    if (req.body === undefined) req.body = {};
    next();
  });
  /**
   * A public address for this workspace, if the owner asks for one. The provider runs here and dials out, so no
   * router is touched and no inbound rule exists — and the server keeps listening on loopback either way.
   */
  const installer = createProviderInstaller({
    // The workspace's own bin, so installing a provider needs no sudo and changes nothing outside this folder.
    binDir: join(
      resolve(deps.workspaceRoot || process.cwd()),
      ".vibe-kanban",
      "bin",
    ),
    onProgress: (progress) => io?.emit("tunnel:install", progress),
  });
  const tunnel = createTunnelService({
    locate: (file: string) =>
      installer.resolve(file) ||
      (spawnSync(process.platform === "win32" ? "where" : "which", [file], {
        stdio: "ignore",
      }).status === 0
        ? file
        : null),
    onChange: (state) => io?.emit("tunnel:changed", state),
  });

  /**
   * Finding the other workspaces on this network. Listening starts straight away because it gives nothing away;
   * saying where this one is waits until LAN mode makes that address answer.
   */
  let instanceId = deps.setting(db, "workspace_instance_id", "");
  if (!instanceId) {
    instanceId = randomUUID();
    deps.setSetting(db, "workspace_instance_id", instanceId);
  }
  const workspaceName = () =>
    String(
      deps.setting(db, "workspace_name", "") ||
        basename(resolve(deps.workspaceRoot || process.cwd())) ||
        "Vibe Kanban",
    );
  const discovery = createDiscoveryService({
    instanceId,
    onChange: (peers) => io?.emit("discovery:changed", { peers }),
  });

  /** Only worth announcing an address the network can answer on, which is what LAN mode means. */
  const announceOnNetwork = () => {
    const reachable = security.config.lanEnabled ? lanUrl(port) : null;
    discovery.advertise(
      reachable && deps.setting(db, "discovery_enabled", "true") !== "false"
        ? {
            name: workspaceName(),
            code: deps.workspaceCode(instanceId),
            url: reachable,
          }
        : null,
    );
  };

  // Built once the server exists, further down; the settings route only ever reaches it later.
  let rebinder: ReturnType<typeof createRebinder> | null = null;
  /** True only while the listener is being moved between addresses, which is not the server going away. */
  let moving = false;

  /**
   * The other workspaces this one is paired with. Each stays whole — its own database, its own providers, its own
   * agents — and the link is only ever "are you there?" in both directions.
   */
  /**
   * The address to hand another workspace, which must be one that actually answers: the public one while sharing,
   * the network one while open to it, and otherwise loopback — which is the whole address when both workspaces are
   * on the same machine, as they are when somebody is trying this out.
   */
  const selfIdentity = () => {
    const shared = tunnel.status();
    if (shared.status === "live" && shared.url)
      return { name: workspaceName(), url: shared.url };
    const onNetwork = security.config.lanEnabled ? lanUrl(port) : null;
    return {
      name: workspaceName(),
      url: onNetwork || `http://127.0.0.1:${port}`,
    };
  };
  /**
   * The address this workspace answers on, written down so anything else holding the database — the CLI, most of
   * all — can pair without being told where it lives.
   */
  const rememberSelf = () => {
    const url = selfIdentity().url;
    if (url && deps.setting(db, "workspace_self_url", "") !== url)
      deps.setSetting(db, "workspace_self_url", url);
  };

  /**
   * What this side can honestly say about its own half of a co-worked ticket.
   *
   * Taken from the ticket itself rather than asked of anybody: its status, how far along it is, and whether an
   * agent is running on it right now. That is what the other side needs to follow this half without being able
   * to see into the workspace — and it costs nobody a status update, which is the point of taking it from what
   * is already true rather than from what somebody remembered to type.
   */
  const coworkState = (entry: any) => {
    const ticketId = Number(entry?.ticketId) || 0;
    if (!ticketId) return {};
    try {
      const ticket = deps.ticketWithGuidance(db, ticketId);
      const running = db
        .prepare(
          `SELECT COUNT(*) AS count FROM gateway_runs
           WHERE ticket_id = ? AND kind = 'agent'
             AND status IN ('queued','starting','running','waiting_for_input')`,
        )
        .get(ticketId) as any;
      return {
        workspace: workspaceName(),
        code: deps.workspaceCode(instanceId),
        ticket: ticket.title,
        status: ticket.status,
        review: ticket.local_review || null,
        progress: Number(ticket.progress_percent) || 0,
        agentRunning: Number(running?.count) > 0,
        at: new Date().toISOString(),
      };
    } catch {
      return {};
    }
  };

  const peers = createPeerService({
    db,
    deps,
    identity: selfIdentity,
    state: coworkState,
    code: () => deps.workspaceCode(instanceId),
    // Asked at the moment of calling, so a co-work link survives the other machine moving.
    resolve: (code: string) => discovery.resolve(code),
    onChange: (list) => io?.emit("peers:changed", { peers: list }),
    onCowork: (entry) => {
      io?.emit("cowork:changed", entry);
      // A part turning done on their machine is the ping this whole mechanism is for: whoever is parked on it
      // wakes now, not at the next heartbeat.
      if (entry?.ticketId)
        void coworkWaits.settle(Number(entry.ticketId)).catch(() => undefined);
    },
    onCoworkMessage: (entry, message) =>
      io?.emit("cowork:message", { coworkId: entry.id, ticketId: entry.ticketId, message }),
  });

  const security = createSecurity({
    db,
    tunnel,
    installer,
    pairWithPeer: (input: { url: string; token: string }) => peers.pair(input),
    peerIdentity: selfIdentity,
    parseJoinCode: deps.parseJoinCode,
    listPeers: deps.listPeers,
    listPeerInvites: deps.listPeerInvites,
    createPeerInvite: deps.createPeerInvite,
    revokePeerInvite: deps.revokePeerInvite,
    revokePeer: deps.revokePeer,
    discovery,
    announce: () => announceOnNetwork(),
    workspaceCode: () => deps.workspaceCode(instanceId),
    listCowork: deps.listCowork,
    setCoworkStatus: deps.setCoworkStatus,
    dropCowork: deps.dropCowork,
    saveCoworkPart: deps.saveCoworkPart,
    deleteCoworkPart: deps.deleteCoworkPart,
    coworkSyncPlan: async (id: string) => {
      const entry = deps.coworkById(db, id);
      const result = await peers.syncPlan(id);
      if (entry?.ticketId)
        await coworkWaits.settle(Number(entry.ticketId)).catch(() => undefined);
      return result;
    },
    coworkPark: (input: any) => coworkWaits.park(input),
    coworkWaitsOn: (ticketId: number) =>
      deps.listCoworkWaits(db, { ticketId, status: "waiting" }),
    coworkById: deps.coworkById,
    listCoworkParts: deps.listCoworkParts,
    unmetDependencies: deps.unmetDependencies,
    bumpCoworkRevision: deps.bumpCoworkRevision,
    approveCoworkPlan: deps.approveCoworkPlan,
    acceptCowork: (id: string) => peers.accept(id),
    coworkSay: (input: any) => peers.say(input),
    coworkAssign: (input: any) => peers.assign(input),
    coworkReport: (input: any) => peers.report(input),
    workspaceName,
    listeningPort: () => port,
    /**
     * Moving the listener between loopback and the network without a restart. Turning LAN mode on used to change
     * nothing until the server was started again, which is a strange thing to ask of a switch — and nothing said so.
     */
    rebind: async (nextHost: string) => {
      if (hostIsPinned || nextHost === host || !rebinder)
        return { host, moved: false };
      // A move closes the listening socket, and closing it is indistinguishable from shutting down unless somebody
      // says so. Without this the workspace kept running while its beacon, its peer pings, its watchers and its
      // dispatch loop had all been torn down underneath it — so turning LAN mode on made it invisible.
      moving = true;
      try {
        const result = await rebinder.move(host, nextHost);
        host = result.host;
        logger.info("listening moved", { host, port });
        announceOnNetwork();
        rememberSelf();
        return result;
      } finally {
        moving = false;
      }
    },
    setting: deps.setting,
    setSetting: deps.setSetting,
    memberById: deps.memberById,
    ownerMember: deps.ownerMember,
    touchMember: deps.touchMember,
    listMembers: deps.listMembers,
    renameMember: deps.renameMember,
    revokeMember: deps.revokeMember,
    createInvite: deps.createInvite,
    listInvites: deps.listInvites,
    revokeInvite: deps.revokeInvite,
    redeemInvite: deps.redeemInvite,
  });
  // A peer is not a person: it presents a pairing secret, not a session, so this sits outside the member boundary.
  app.use(
    "/api",
    createPeerRouter({
      db,
      deps,
      identity: selfIdentity,
      onChange: () => io?.emit("peers:changed", { peers: deps.listPeers(db) }),
      onCowork: (entry) => {
        io?.emit("cowork:invited", entry);
        // The other workspace's plan arrives through this router, not through the service — so the wake has to
        // be here too, or a part turning done on their machine only reaches us at the next heartbeat.
        if (entry?.ticketId)
          void coworkWaits.settle(Number(entry.ticketId)).catch(() => undefined);
      },
      state: coworkState,
      onCoworkMessage: (entry: any, message: unknown) =>
        io?.emit("cowork:message", { coworkId: entry.id, ticketId: entry.ticketId, message }),
      code: () => deps.workspaceCode(instanceId),
      // Anybody on the network can reach this one, so it is rate limited like the password is.
      knockLimit: security.knockLimit,
    }),
  );
  app.use("/api", security.publicRouter);
  app.use("/api", security.protectedRouter);
  const providerRegistry = createProviderRegistry(db, security.vault);
  let dispatch: any;
  let operations: any;
  let triageFailedRun: ((event: any) => void) | null = null;
  let mirrorToCoworkers: ((event: any) => void) | null = null;
  const gatewayPersistence = createGatewayPersistence(
    db,
    (event) => {
      io?.emit("gateway:event", event);
      triageFailedRun?.(event);
      mirrorToCoworkers?.(event);
    },
    (run, usage) => operations?.enforceUsage(run, usage),
    /**
     * Who else is on this ticket, added to every run whatever started it.
     *
     * It is the server's fact, not the caller's: the browser should not be the one asserting that another
     * workspace is co-working something, and a run started from the CLI or from dispatch would never say so.
     */
    (input: any) => {
      const ticketId = Number(input?.ticketId) || 0;
      if (!ticketId) return input?.contextSnapshot;
      const links = deps
        .listCowork(db, { ticketId })
        .filter((link: any) => link.live);
      if (!links.length) return input?.contextSnapshot;
      return {
        ...(input?.contextSnapshot || {}),
        coWork: {
          yourPart:
            links.find((link: any) => link.direction === "received")?.part ||
            null,
          with: links.map((link: any) => ({
            workspace: link.peerName,
            code: link.peerCode,
            theirPart: link.direction === "sent" ? link.part : null,
            status: link.status,
            answering: link.online,
            said: deps
              .listCoworkMessages(db, { coworkId: link.id })
              .slice(-20)
              .map((message: any) => ({
                from:
                  message.origin === "ours" ? "this workspace" : link.peerName,
                kind: message.kind,
                author: message.author,
                text: String(message.body || "").slice(0, 2000),
                at: message.createdAt,
              })),
          })),
        },
      };
    },
  );
  /**
   * Waking agents parked on each other's parts.
   *
   * Built before the peer service because that is what calls it: the moment another workspace's plan arrives,
   * anybody waiting on a part that just turned `done` is woken — which is what makes this a ping rather than a
   * poll. Its own sweep only exists for deadlines, which nothing else would notice.
   */
  const coworkWaits = createCoworkWaits({
    db,
    deps,
    persistence: gatewayPersistence,
    code: () => deps.workspaceCode(instanceId),
    onChange: (ticketId: number) =>
      io?.emit("cowork:waits", {
        ticketId,
        waits: deps.listCoworkWaits(db, { ticketId, status: "waiting" }),
      }),
  });

  const runtimeManager = createRuntimeManager(gatewayPersistence, {
    withLaunchConfig: (input, action) =>
      providerRegistry.withRuntimeConfig(input.model, input.runtimeId, action),
    // Configured providers that nothing routed to would otherwise be invisible: the agent quietly uses its own settings.
    unroutedNotice: () => {
      const registry = providerRegistry.list();
      if (!registry.providers.some((provider: any) => provider.enabled))
        return null;
      const reachable =
        registry.models.some((model: any) => model.enabled) ||
        registry.routes.some((route: any) => route.enabled);
      return reachable
        ? "No model or route was selected, so this run used the agent's own configuration instead of a configured provider."
        : "No provider was applied: the configured providers have no enabled model, so this run used the agent's own configuration.";
    },
    onHeartbeat: (session) => dispatch?.heartbeatRun(session.runId),
  });
  const routing = createRoutingService(db, providerRegistry, runtimeManager);
  operations = createOperationsService(
    db,
    gatewayPersistence,
    providerRegistry,
  );
  const proxy = createProxyService(
    providerRegistry,
    routing,
    gatewayPersistence,
    { operations },
  );
  const assist = createAssistService({
    db,
    proxy,
    registry: providerRegistry,
    routing,
    persistence: gatewayPersistence,
  });
  const embeddings = createEmbeddingIndex({
    db,
    registry: providerRegistry,
    vault: security.vault,
  });
  dispatch = createDispatchService({
    db,
    deps,
    persistence: gatewayPersistence,
    runtimes: runtimeManager,
    routing,
    registry: providerRegistry,
    operations,
    /**
     * Who decides the shape of the work. One structured question rather than an agent session: it is choosing how
     * to proceed, not doing anything, so it needs no workspace and no runtime.
     */
    elect: async (ticketId: number) => {
      const ticket = deps.ticketWithGuidance(db, ticketId);
      if (!ticket) return null;
      const suggestion = await assist.suggest({
        kind: election.kind,
        subjectType: "ticket",
        subjectId: String(ticketId),
        system: election.system,
        prompt: election.prompt({
          ticket,
          workflows: (deps.listWorkflows().workflows || []).map(
            (item: any) => item.name,
          ),
          skills: (deps.listSkills().skills || []).map(
            (item: any) => item.name,
          ),
        }),
        expectJson: true,
        shape: election.shape,
      });
      return (suggestion?.payload as any) || null;
    },
  });
  app.use("/api", createProviderRouter(providerRegistry));
  app.use("/api", createGatewayPersistenceRouter(gatewayPersistence));
  app.use("/api", createRuntimeRouter(runtimeManager, dispatch?.claims));
  app.use("/api", createRoutingRouter(routing));
  app.use(
    "/api",
    createDispatchRouter(dispatch, (res) => {
      const member = res.locals.gatewaySession?.member;
      return member ? deps.memberTicketScope(db, member) : null;
    }),
  );
  app.use("/api", createOperationsRouter(operations));
  /**
   * A failed run explains itself. The diagnosis is written back as an event, so it appears in the conversation and in
   * Operations next to the failure. Runs the workspace started to ask a model something are skipped: triaging the
   * triage would loop, and one attempt per run keeps a broken provider from being asked about itself repeatedly.
   */
  const triaged = new Set<string>();
  /**
   * Putting this side's agent in front of the other side's people.
   *
   * Co-work is two agents on two machines, each configured by whoever owns it, each working its own part against
   * its own checkout. What makes it collaboration rather than two people working alone is that each can see what
   * the other's agent is doing — so a run starting and a run finishing, with what it came back with, are mirrored
   * across every live link on that ticket.
   *
   * Only ever outward, and only ever text: nothing arriving from the other side is executed, and nothing about
   * this workspace beyond this ticket's turns is reachable through it.
   */
  mirrorToCoworkers = createCoworkMirror({
    persistence: gatewayPersistence,
    links: (ticketId: number) =>
      deps.listCowork(db, { ticketId }).filter((link: any) => link.live),
    say: (input) => peers.say(input),
    author: () => `${workspaceName()}'s agent`,
  }).handle;

  triageFailedRun = (event: any) => {
    if (event?.type !== "run.error" || !event.runId || triaged.has(event.runId))
      return;
    if (!assist.available()) return;
    const run = gatewayPersistence.repository.run(event.runId);
    if (!run || run.kind !== "agent") return;
    triaged.add(event.runId);
    if (triaged.size > 200)
      triaged.delete(triaged.values().next().value as string);
    setTimeout(() => {
      void (async () => {
        try {
          const digest = runDigest(gatewayPersistence, event.runId);
          const suggestion = await assist.suggest({
            kind: triage.kind,
            subjectType: "run",
            subjectId: event.runId,
            system: triage.system,
            prompt: triage.prompt(digest),
            expectJson: true,
            shape: triage.shape,
          });
          gatewayPersistence.appendEvent(event.runId, "run.triage", {
            cause: suggestion.title,
            fix: suggestion.body,
            confidence: suggestion.payload.confidence,
            suggestionId: suggestion.id,
          });
        } catch (error) {
          logger.warn("run triage failed", {
            runId: event.runId,
            error: error instanceof Error ? error.message : String(error),
          });
        }
      })();
      // A moment after the failure, so the run has finished writing its own story before it is read back.
    }, 1_500);
  };

  app.use(
    "/api",
    createAssistRouter(assist, {
      db,
      embeddings,
      ticket: (id: number) => deps.ticketWithGuidance(db, id),
      workspaceRoot: () => deps.workspaceRoot,
      workflow: (name: string) => {
        const value = deps.loadWorkflow(name);
        return value
          ? { name: value.name, document: value.rendered || "" }
          : null;
      },
    }),
  );
  app.use(
    "/api",
    createApiRouter(deps, {
      db,
      notify: () => emitNewEvents("api"),
      notifyWorkspace,
      /**
       * Asking another workspace to take part of a ticket.
       *
       * What travels is a sentence about the work and a secret good for this one ticket's co-work endpoints. It
       * is not an invitation into this workspace and never was one: nobody gets a session here, nobody sees this
       * board, and the far side writes its own ticket for the work and does it with its own agent. Letting
       * somebody into this workspace from elsewhere is a remote session, which is a different feature.
       */
      /**
       * Dividing the ticket between the workspaces on it.
       *
       * The elector decides the shape of the work inside one workspace; this decides which half is whose across
       * two. An agent reads the ticket and what the two sides have already said, and proposes parts with an owner
       * each. They are written into the shared plan, pushed to everybody, and the reason is posted into the
       * conversation — so both sides see the division and why, and either can change or drop a part.
       *
       * A proposal, not an instruction. Agent first, and the people watching can overrule it.
       */
      divideCowork: async (ticketId: number) => {
        const links = deps
          .listCowork(db, { ticketId })
          .filter((link: any) => link.live);
        if (!links.length) throw new Error("nobody is co-working this ticket");
        if (!assist.available())
          throw new Error(
            "dividing the work needs a model: configure a provider first",
          );
        const ticket = deps.ticketWithGuidance(db, ticketId);
        const ourCode = deps.workspaceCode(instanceId);
        const suggestion = await assist.suggest({
          kind: division.kind,
          subjectType: "ticket",
          subjectId: String(ticketId),
          system: division.system,
          prompt: division.prompt({
            ticket,
            workspaces: [
              { name: workspaceName(), code: ourCode, theirs: false },
              ...links.map((link: any) => ({
                name: link.peerName,
                code: link.peerCode,
                theirs: true,
              })),
            ],
            said: links.flatMap((link: any) =>
              deps
                .listCoworkMessages(db, { coworkId: link.id })
                .slice(-10)
                .map(
                  (message: any) =>
                    `${message.origin === "ours" ? workspaceName() : link.peerName}: ${message.body}`,
                ),
            ),
          }),
          expectJson: true,
          shape: division.shape,
        });
        const decided = (suggestion?.payload as any)?.parts || [];
        if (!decided.length) throw new Error("the division came back empty");

        // The same list on every link: there is one division of one ticket, however many workspaces are on it.
        const known = new Set([ourCode, ...links.map((l: any) => l.peerCode)]);
        for (const link of links) {
          for (const part of decided)
            deps.saveCoworkPart(db, {
              coworkId: link.id,
              // A part for a workspace nobody here knows is ours to do rather than nobody's.
              ownerCode: known.has(part.ownerCode) ? part.ownerCode : ourCode,
              title: part.focus ? `${part.title} — ${part.focus}` : part.title,
            });
          await peers.syncPlan(link.id).catch(() => undefined);
          await peers
            .say({
              id: link.id,
              kind: "part",
              author: `${workspaceName()}'s agent`,
              body: `Divided the work: ${decided
                .map((part: any) => `${part.ownerCode} takes ${part.title}`)
                .join("; ")}.${suggestion?.body ? ` ${suggestion.body}` : ""}`,
            })
            .catch(() => undefined);
        }
        return { parts: decided, reason: suggestion?.body || "" };
      },
      /** The same secret the Invite button sends, for handing over some other way. */
      coworkCode: (ticketId: number) => {
        const opened = deps.openCowork(db, { ticketId });
        return { joinCode: `${deps.workspaceCode(instanceId)}#${opened.secret}` };
      },
      inviteToCowork: async (
        ticketId: number,
        input: { peerUrl: string; peerName?: string; peerCode?: string; part: string },
      ) => {
        const ticket = deps.ticketWithGuidance(db, ticketId);
        const known = discovery
          .peers()
          .find((peer: any) => peer.url === deps.peerUrl(input.peerUrl));
        return peers.ask({
          peerUrl: input.peerUrl,
          peerName: input.peerName || known?.name || "Vibe Kanban",
          peerCode: input.peerCode || known?.code || "",
          ticketId,
          title: ticket.title,
          part: input.part,
        });
      },
      /** A mention reaches only the person it is about: everyone else has no business seeing it appear. */
      onMention: (memberId: string, mention: unknown) => {
        for (const [socketId, entry] of presence.entries()) {
          if (entry.member?.id === memberId)
            io?.to(socketId).emit("mention:new", mention);
        }
      },
      /**
       * What a person decides on a ticket reaches the agent that is doing the work. A live session is told directly,
       * in the conversation it is already in. When nothing is listening, a review answer starts the next run instead,
       * and anything else is left in the ticket where the agent reads it at its next step.
       */
      onInteraction: (
        ticketId: number,
        interaction: { kind: string; status?: string; note: string },
      ) => {
        const said =
          {
            approve: "The execution plan was approved. Carry on with it.",
            comment: "A reviewer left a comment on the ticket.",
            "question-answered":
              "A question you asked on the ticket has been answered.",
            cancel:
              "This ticket was cancelled. Stop work and leave the branch as it is.",
            "local-review":
              interaction.status === "confirmed"
                ? "Local review is confirmed. Record the commits, open the pull request, and take the ticket to its next state."
                : "Local review asked for changes before this work can be committed.",
          }[interaction.kind] || "The ticket changed.";
        const message = [said, interaction.note.trim()]
          .filter(Boolean)
          .join("\n\n");
        try {
          const { delivered } = dispatch.notifyTicket(ticketId, message);
          if (delivered) {
            logger.info("told the agent what changed on the ticket", {
              ticketId,
              kind: interaction.kind,
              delivered,
            });
            return;
          }
        } catch (error) {
          logger.warn("could not reach the agent session for this ticket", {
            ticketId,
            error: error instanceof Error ? error.message : String(error),
          });
        }
        if (interaction.kind !== "local-review" || !interaction.status) return;
        void (
          interaction.status === "confirmed"
            ? dispatch.reviewConfirmed(ticketId, interaction.note)
            : dispatch.changesRequested(ticketId, interaction.note)
        )
          .then((lease: any) => {
            if (lease)
              logger.info("continued the agent after local review", {
                ticketId,
                status: interaction.status,
                leaseId: lease.primary?.id,
              });
            else
              logger.info(
                "local review answered with no agent session to continue",
                { ticketId, status: interaction.status },
              );
          })
          .catch((error: unknown) =>
            logger.error("could not continue the agent after local review", {
              ticketId,
              error: error instanceof Error ? error.message : String(error),
            }),
          );
      },
    }),
  );
  // OpenAI-compatible proxy routes inherit the same boundary before their implementation is mounted.
  app.use("/v1", security.protect, createProxyRouter(proxy));
  configureHttp(app, dist);
  app.use(handleHttpError);
  const server = createServer(app);
  rebinder = createRebinder({
    server,
    port,
    // Dropped on purpose: holding a websocket open would hold the old address with it.
    disconnectClients: () => io?.disconnectSockets(true),
  });
  io = new SocketServer(server, {
    cors: {
      origin(origin, callback) {
        if (
          !origin ||
          !security.config.lanEnabled ||
          security.config.allowedOrigins.includes(origin)
        )
          return callback(null, true);
        try {
          new URL(origin);
          callback(null, true);
        } catch {
          callback(new Error("origin is not allowed"), false);
        }
      },
      credentials: true,
    },
  });
  io.use((socket, next) => {
    const origin = socket.handshake.headers.origin;
    if (security.config.lanEnabled && origin) {
      try {
        const originHost = new URL(origin).host.toLowerCase();
        const requestHost = String(
          socket.handshake.headers.host || "",
        ).toLowerCase();
        if (
          originHost !== requestHost &&
          !security.config.allowedOrigins.includes(origin)
        )
          return next(new Error("origin is not allowed"));
      } catch {
        return next(new Error("origin is not allowed"));
      }
    }
    const session = security.auth.authenticateSocket(
      socket.handshake.headers as Record<string, string | string[] | undefined>,
    );
    if (!session) return next(new Error("authentication required"));
    socket.data.gatewaySession = session;
    next();
  });
  /**
   * Who is here and what they are looking at. Presence is deliberately in memory: a restart clears it, which is
   * correct, because nobody is present across a restart. One entry per person rather than per tab, so someone with
   * the board and a ticket open in two windows is one person, not two.
   */
  const presence = new Map<
    string,
    {
      member: any;
      view: string;
      ticketId: number | null;
      sessionId: string | null;
      at: number;
    }
  >();
  let presenceFlush: ReturnType<typeof setTimeout> | null = null;
  const presenceRoster = () => {
    const byMember = new Map<string, any>();
    for (const entry of presence.values()) {
      if (!entry.member) continue;
      const existing = byMember.get(entry.member.id);
      if (existing) {
        existing.connections += 1;
        // The most recently moved tab is the one worth showing.
        if (entry.at <= existing.at) continue;
      }
      byMember.set(entry.member.id, {
        id: entry.member.id,
        displayName: entry.member.displayName,
        role: entry.member.role,
        color: entry.member.color,
        view: entry.view,
        ticketId: entry.ticketId,
        sessionId: entry.sessionId,
        at: entry.at,
        connections: existing ? existing.connections : 1,
      });
    }
    return [...byMember.values()].sort((a, b) =>
      a.displayName.localeCompare(b.displayName),
    );
  };
  const announcePresence = () => {
    // Dragging through tickets should not fan out an event per hover.
    if (presenceFlush) return;
    presenceFlush = setTimeout(() => {
      presenceFlush = null;
      io?.emit("presence:changed", { members: presenceRoster() });
    }, 250);
  };

  io.on("connection", (socket) => {
    socket.emit("tickets:ready", { connected: true });
    const member = socket.data.gatewaySession?.member || null;
    presence.set(socket.id, {
      member,
      view: "board",
      ticketId: null,
      sessionId: null,
      at: Date.now(),
    });
    announcePresence();
    socket.on(
      "presence:here",
      (where: { view?: string; ticketId?: number; sessionId?: string }) => {
        const entry = presence.get(socket.id);
        if (!entry) return;
        entry.view = String(where?.view || "board").slice(0, 40);
        entry.ticketId = Number.isInteger(where?.ticketId)
          ? Number(where?.ticketId)
          : null;
        entry.sessionId = where?.sessionId
          ? String(where.sessionId).slice(0, 80)
          : null;
        entry.at = Date.now();
        announcePresence();
      },
    );
    socket.on("disconnect", () => {
      presence.delete(socket.id);
      announcePresence();
    });
    socket.on(
      "gateway:catch-up",
      (
        request: { runId?: string; after?: number },
        acknowledge?: (events: unknown[]) => void,
      ) => {
        try {
          const events = request?.runId
            ? gatewayPersistence.events(
                request.runId,
                Number(request.after) || 0,
                1000,
              )
            : [];
          if (acknowledge) acknowledge(events);
          else
            socket.emit("gateway:catch-up", { runId: request?.runId, events });
        } catch (error) {
          socket.emit("gateway:error", { message: "Gateway catch-up failed" });
          logger.error("gateway catch-up failed", {
            runId: request?.runId,
            error: error instanceof Error ? error.message : String(error),
          });
        }
      },
    );
  });
  gatewayPersistence.recover();

  const poll = setInterval(() => emitNewEvents("sqlite"), 500);
  const dispatchPoll = setInterval(() => {
    void dispatch.pump().catch((error: unknown) =>
      logger.error("dispatch pump failed", {
        error: error instanceof Error ? error.message : String(error),
      }),
    );
  }, 1000);
  const closeWatchers = watchWorkspaceFiles({
    agentsDir: deps.agentsDir,
    workspaceRoot: deps.workspaceRoot,
    instructionFiles: deps.INSTRUCTION_FILES,
    suppressed,
    known,
    emitWorkspace,
    classifyDiskChange: deps.classifyDiskChange,
    recordWorkspaceRevision: deps.recordWorkspaceRevision,
    db,
    toPosix: deps.toPosix,
  });
  server.on("close", () => {
    if (moving) return;
    clearInterval(poll);
    clearInterval(dispatchPoll);
    closeWatchers();
    void runtimeManager.close();
    tunnel.stop();
    discovery.stop();
    peers.stop();
  });

  // A tunnel outliving the server would leave a public address pointing at a port nothing is listening on.
  for (const signal of ["SIGINT", "SIGTERM"] as const) {
    process.once(signal, () => {
      tunnel.stop();
      discovery.stop();
      peers.stop();
      process.exit(0);
    });
  }

  process.on("uncaughtException", (error) =>
    logger.error("uncaught exception", { error: error.stack || error.message }),
  );
  process.on("unhandledRejection", (reason) =>
    logger.error("unhandled rejection", {
      reason: reason instanceof Error ? reason.stack : String(reason),
    }),
  );
  server.on("error", (error) => {
    logger.error("cannot listen", { host, port, error: error.message });
    process.exit(1);
  });
  tunnel.listeningOn(port);
  discovery.start();
  peers.start();
  // A wait whose agent did not survive says so rather than sitting there claiming somebody is still working.
  coworkWaits.recover();
  // Deadlines are the one ending nothing else would notice, so something comes looking.
  const waitSweep = setInterval(
    () => void coworkWaits.sweep().catch(() => undefined),
    30_000,
  );
  server.on("close", () => clearInterval(waitSweep));
  server.listen(port, host, () => {
    announceOnNetwork();
    rememberSelf();
    const address = server.address();
    console.log(
      `Vibe Kanban running at http://${host}:${typeof address === "object" && address ? address.port : port}`,
    );
    console.log(`SQLite database: ${databasePath}`);
  });
}
