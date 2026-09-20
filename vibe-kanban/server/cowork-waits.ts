import { randomUUID } from "node:crypto";
import { logger } from "./logging.ts";

/**
 * Waking agents that are parked on each other.
 *
 * Co-work is two agents on two machines that cannot see each other, so a part that depends on somebody else's
 * work has to be waited for. An agent that waits by re-reading a status in a loop burns tokens to do nothing and
 * still misses the moment the answer arrives. So: park, and be woken.
 *
 * The machinery for that already existed here for a different reason. When an agent asks a person something,
 * `requestInput` puts its session into `waiting_for_input` — the process parks, costs nothing, and shows up in
 * the app's "agent waiting" badge — and `answerInput` puts it back to `running` with the answer delivered into
 * the live runtime. A cross-workspace dependency is the same shape with a different thing doing the answering.
 *
 * The rule about when a wait is over lives in the domain and is pure; this is the half that does the waking, and
 * it is called from everywhere a plan changes — including the moment another workspace's merge arrives.
 */
export function createCoworkWaits(options: {
  db: any;
  deps: Record<string, any>;
  persistence: {
    requestInput: (sessionId: string, input: any) => any;
    answerInput: (
      sessionId: string,
      requestId: string,
      response: unknown,
    ) => Promise<unknown>;
    session: (id: string) => any;
  };
  /** This workspace's code, so a part of our own is never mistaken for one we are waiting on. */
  code: () => string;
  onChange?: (ticketId: number) => void;
}) {
  const { db, deps } = options;

  /**
   * Parking a run until the parts it named have landed.
   *
   * Answers straight away when there is nothing to wait for, because an agent told to wait for nothing should
   * carry on rather than stop and ask somebody.
   */
  const park = (input: {
    ticketId: number;
    coworkId?: string | null;
    kind?: "part" | "reply" | "approval";
    waitingOn: string[];
    sessionId?: string | null;
    timeoutMs?: number;
  }) => {
    if (!input.waitingOn.length)
      return { ready: true, reason: "nothing to wait for", wait: null };
    // Minted here so the wait and the parked request agree on it. Made after the row instead, it was never
    // written down — and then nothing could be woken, because waking is done by request id.
    const requestId = `cowork-wait:${randomUUID()}`;
    const wait = deps.openCoworkWait(db, {
      ...input,
      requestId: input.sessionId ? requestId : null,
    });
    if (input.sessionId)
      options.persistence.requestInput(input.sessionId, {
        requestId,
        prompt: describe(input.waitingOn, input.kind || "part"),
        kind: "cowork-wait",
        metadata: { waitId: wait.id, waitingOn: input.waitingOn },
      });
    options.onChange?.(input.ticketId);
    return { ready: false, wait };
  };

  /** What the parked agent is told it is waiting for, in the terms it will read it back in. */
  const describe = (waitingOn: string[], kind: string) => {
    if (kind === "approval")
      return `Waiting for every workspace to approve revision ${waitingOn[0]} of the plan.`;
    if (kind === "reply") return "Waiting for the other workspace to reply.";
    const titles = waitingOn
      .map((id) => partTitle(id) || id)
      .filter(Boolean)
      .join(", ");
    return `Waiting for another workspace to finish: ${titles}. You will be told when it lands, or when it is not coming.`;
  };

  const partTitle = (id: string) => {
    for (const link of deps.listCowork(db, {}))
      for (const part of deps.listCoworkParts(db, { coworkId: link.id }))
        if (part.id === id) return part.title;
    return "";
  };

  /**
   * Waking everybody on a ticket whose wait is over — with good news or bad.
   *
   * Called after any change to the plan, local or arriving from the other side, and on a timer for the deadlines
   * nothing else would notice. A wait that is never answered is the failure this whole mechanism exists to
   * prevent, so the sweep has no early return and no condition under which it skips one.
   */
  const settle = async (ticketId: number) => {
    const settled = deps.settleCoworkWaits(db, {
      ticketId,
      selfCode: options.code(),
    });
    if (!settled.length) return [];
    for (const item of settled) {
      deps.closeCoworkWait(db, {
        id: item.wait.id,
        status: item.status,
        reason: item.reason,
      });
      if (!item.wait.sessionId) continue;
      try {
        await options.persistence.answerInput(
          item.wait.sessionId,
          item.wait.requestId,
          item.status === "ready"
            ? `What you were waiting for has landed: ${item.reason}. Carry on with your part.`
            : `What you were waiting for is not coming: ${item.reason}. Say so in the shared conversation and stop rather than doing their part yourself.`,
        );
      } catch (error) {
        // The session may have been cancelled while parked; the wait is closed either way.
        logger.info("could not wake a parked agent", {
          wait: item.wait.id,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
    options.onChange?.(ticketId);
    return settled;
  };

  /** Every ticket with somebody parked on it, so a sweep does not have to be told where to look. */
  const waitingTickets = () => [
    ...new Set(
      deps
        .listCoworkWaits(db, { status: "waiting" })
        .map((wait: any) => wait.ticketId),
    ),
  ];

  return {
    park,
    settle,
    /** Deadlines are the one ending nothing else would notice, so something has to come looking. */
    async sweep() {
      for (const ticketId of waitingTickets())
        await settle(ticketId as number).catch(() => undefined);
    },
    /**
     * A wait whose session did not survive a restart is woken as abandoned rather than left.
     *
     * Its agent is gone, so nobody is listening — but the row would otherwise sit there claiming somebody is
     * still working, and the next person to read the plan would believe it.
     */
    recover() {
      for (const wait of deps.listCoworkWaits(db, { status: "waiting" })) {
        if (!wait.sessionId) continue;
        const session = (() => {
          try {
            return options.persistence.session(wait.sessionId);
          } catch {
            return null;
          }
        })();
        if (session && session.status !== "orphaned") continue;
        deps.closeCoworkWait(db, {
          id: wait.id,
          status: "abandoned",
          reason: "the agent that was waiting did not survive a restart",
        });
        logger.info("abandoned a wait whose agent is gone", { wait: wait.id });
      }
    },
  };
}
