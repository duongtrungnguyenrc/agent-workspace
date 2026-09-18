type EventRow = {
  ticketId: number;
  type: string;
  payload: Record<string, any>;
  createdAt: string;
};

const hours = (from: string, to: string) =>
  Math.max(0, (Date.parse(to) - Date.parse(from)) / 3_600_000);
const median = (values: number[]) => {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return Number(
    (sorted.length % 2
      ? sorted[middle]
      : (sorted[middle - 1] + sorted[middle]) / 2
    ).toFixed(2),
  );
};

/**
 * What the board can say about its own process. Every number here comes from events tickets already record, so it is
 * describing what happened rather than what anyone thinks happened.
 *
 * - how long a ticket waits between the stages that matter, in hours
 * - how often a gate bounces work back, which is the expensive kind of rework
 * - where tickets are sitting right now
 */
export function workflowTelemetry(
  db: any,
  { since = 90 }: { since?: number } = {},
) {
  const cutoff = new Date(Date.now() - since * 86_400_000).toISOString();
  const events = db
    .prepare(
      `SELECT ticket_id AS ticketId, type, payload, created_at AS createdAt FROM ticket_events WHERE created_at >= ? ORDER BY id`,
    )
    .all(cutoff)
    .map((row: any) => ({
      ...row,
      payload: (() => {
        try {
          return JSON.parse(row.payload);
        } catch {
          return {};
        }
      })(),
    })) as EventRow[];
  const tickets = db
    .prepare(
      `SELECT id, title, status, workflow_name AS workflowName, local_review AS localReview, created_at AS createdAt, updated_at AS updatedAt FROM tickets WHERE created_at >= ?`,
    )
    .all(cutoff) as any[];

  const byTicket = new Map<number, EventRow[]>();
  for (const event of events)
    byTicket.set(event.ticketId, [
      ...(byTicket.get(event.ticketId) || []),
      event,
    ]);

  const first = (list: EventRow[], type: string) =>
    list.find((event) => event.type === type)?.createdAt || "";
  const durations: Record<string, number[]> = {
    intakeToApproval: [],
    approvalToStart: [],
    startToReview: [],
    reviewToClose: [],
  };
  let bounced = 0;
  let reviewed = 0;
  const workflows = new Map<string, number>();

  for (const ticket of tickets) {
    const list = byTicket.get(ticket.id) || [];
    const created = ticket.createdAt;
    const approved = first(list, "ticket.approved");
    const started = first(list, "ticket.implementation_started");
    const review =
      first(list, "ticket.review_requested") ||
      first(list, "ticket.local_review_requested");
    const closed = first(list, "ticket.closed");
    if (approved) durations.intakeToApproval.push(hours(created, approved));
    if (approved && started)
      durations.approvalToStart.push(hours(approved, started));
    if (started && review) durations.startToReview.push(hours(started, review));
    if (review && closed) durations.reviewToClose.push(hours(review, closed));
    const changes = list.filter(
      (event) =>
        event.type === "ticket.local_review_changes_requested" ||
        (event.type === "ticket.local_review" &&
          event.payload?.status === "changes_requested"),
    );
    if (list.some((event) => event.type.startsWith("ticket.local_review")))
      reviewed += 1;
    if (changes.length) bounced += 1;
    if (ticket.workflowName)
      workflows.set(
        ticket.workflowName,
        (workflows.get(ticket.workflowName) || 0) + 1,
      );
  }

  const blocked = tickets.filter((ticket) => ticket.status === "hold").length;
  const waitingOnQuestions =
    db
      .prepare(
        `SELECT COUNT(*) AS count FROM tickets WHERE TRIM(open_questions) <> '' AND created_at >= ?`,
      )
      .get(cutoff)?.count || 0;

  return {
    since,
    tickets: tickets.length,
    stages: {
      intakeToApproval: {
        medianHours: median(durations.intakeToApproval),
        samples: durations.intakeToApproval.length,
      },
      approvalToStart: {
        medianHours: median(durations.approvalToStart),
        samples: durations.approvalToStart.length,
      },
      startToReview: {
        medianHours: median(durations.startToReview),
        samples: durations.startToReview.length,
      },
      reviewToClose: {
        medianHours: median(durations.reviewToClose),
        samples: durations.reviewToClose.length,
      },
    },
    localReview: {
      reviewed,
      bounced,
      bounceRate: reviewed ? Number((bounced / reviewed).toFixed(2)) : 0,
    },
    nowBlocked: blocked,
    withOpenQuestions: Number(waitingOnQuestions),
    workflows: [...workflows.entries()]
      .map(([name, count]) => ({ name, tickets: count }))
      .sort((a, b) => b.tickets - a.tickets),
  };
}

/** The same numbers as a few lines of text, which is what a model can actually reason about. */
export function telemetrySummary(value: ReturnType<typeof workflowTelemetry>) {
  const stage = (
    label: string,
    entry: { medianHours: number; samples: number },
  ) =>
    `${label}: median ${entry.medianHours} hours over ${entry.samples} ticket${entry.samples === 1 ? "" : "s"}`;
  return [
    `Window: the last ${value.since} days, ${value.tickets} tickets.`,
    stage("Intake to approval", value.stages.intakeToApproval),
    stage("Approval to implementation start", value.stages.approvalToStart),
    stage("Start to review", value.stages.startToReview),
    stage("Review to close", value.stages.reviewToClose),
    `Local review bounced ${value.localReview.bounced} of ${value.localReview.reviewed} reviewed tickets back for changes.`,
    `${value.nowBlocked} tickets are on hold now, and ${value.withOpenQuestions} still carry open questions.`,
    value.workflows.length
      ? `Workflows in use: ${value.workflows.map((item) => `${item.name} (${item.tickets})`).join(", ")}.`
      : "No ticket recorded a workflow.",
  ].join("\n");
}
