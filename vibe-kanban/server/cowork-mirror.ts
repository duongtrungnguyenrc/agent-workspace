/**
 * Putting this side's agent in front of the other side's people.
 *
 * Co-work is two agents on two machines, each configured by whoever owns it, each working its own part against
 * its own checkout. What makes that collaboration rather than two people working alone is that each can see what
 * the other's agent is doing — so a run starting, and what it came back with, are mirrored across every live link
 * on that ticket.
 *
 * Only ever outward, and only ever text: nothing arriving from the other side is executed, and nothing about this
 * workspace beyond this ticket's turns is reachable through it.
 *
 * Its own file because the first version of it was wrong in two quiet ways and neither showed up as an error. It
 * matched `succeeded`, which is a proxy run's ending — an agent run ends at `completed`, so nothing ever fired.
 * And it read the answer out of the message table, which holds what the console posted there: the person's own
 * prompts. Both bugs look exactly like "the other side is not saying much".
 */

/** How an agent run can end. Not `succeeded` — that belongs to the other state machine. */
export const RUN_ENDINGS = ["completed", "failed", "cancelled", "interrupted"];

export function createCoworkMirror(options: {
  persistence: {
    repository: { run: (id: string) => any; conversation: (id: string) => any };
    events: (runId: string, after?: number, limit?: number) => any[];
  };
  /** The live co-work links on a ticket, or none. */
  links: (ticketId: number) => any[];
  say: (input: {
    id: string;
    kind: string;
    author: string;
    body: string;
  }) => Promise<unknown>;
  author: () => string;
  /** Long answers are trimmed: this is a window into the work, not a transcript of it. */
  limit?: number;
}) {
  const seen = new Set<string>();
  const limit = options.limit ?? 4000;

  /**
   * What the agent actually answered.
   *
   * An answer is not a stored message — it arrives as a stream of `output.delta` events on the "answer" channel
   * and is assembled by whoever reads them.
   */
  const answerOf = (runId: string) => {
    try {
      const text = options.persistence
        .events(runId, 0, 1000)
        .filter(
          (event) =>
            event.type === "output.delta" &&
            (event.payload?.channel || "answer") === "answer",
        )
        .map((event) =>
          String(event.payload?.delta ?? event.payload?.content ?? ""),
        )
        .join("")
        .trim();
      return text.length > limit ? `${text.slice(0, limit)}…` : text;
    } catch {
      return "";
    }
  };

  return {
    answerOf,
    /** Called with every gateway event; says something only when there is something to say. */
    handle(event: any) {
      const started =
        event?.type === "dispatch.started" ||
        (event?.type === "run.status" && event.payload?.status === "running");
      const ended =
        event?.type === "run.status" &&
        RUN_ENDINGS.includes(event.payload?.status);
      if ((!started && !ended) || !event.runId) return null;

      const run = options.persistence.repository.run(event.runId);
      if (!run || run.kind !== "agent") return null;
      const conversation = options.persistence.repository.conversation(
        run.conversationId,
      );
      const ticketId = Number(conversation?.ticketId) || 0;
      if (!ticketId) return null;
      const links = options.links(ticketId);
      if (!links.length) return null;

      // One "started" per run, however many times it passes back through running after a question.
      const key = `${event.runId}:${started ? "started" : "ended"}`;
      if (seen.has(key)) return null;
      seen.add(key);
      if (seen.size > 400) seen.delete(seen.values().next().value as string);

      const answer = started ? "" : answerOf(event.runId);
      const body = started
        ? "started working on it"
        : event.payload?.status === "completed"
          ? answer || "finished its run without saying anything"
          : `stopped: the run ${event.payload?.status}${answer ? `\n\n${answer}` : ""}`;
      for (const link of links)
        void options
          .say({ id: link.id, kind: "agent", author: options.author(), body })
          .catch(() => undefined);
      return body;
    },
  };
}
