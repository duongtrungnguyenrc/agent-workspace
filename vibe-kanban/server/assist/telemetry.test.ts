import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
// @ts-expect-error the production domain is JavaScript by design
import { openDb } from "../../cli/domain.mjs";
import { telemetrySummary, workflowTelemetry } from "./telemetry.ts";

function setup() {
  const directory = mkdtempSync(join(tmpdir(), "vk-telemetry-"));
  const previous = process.env.VIBE_KANBAN_DB;
  process.env.VIBE_KANBAN_DB = join(directory, "test.sqlite");
  const db = openDb();
  const at = (hoursAgo: number) =>
    new Date(Date.now() - hoursAgo * 3_600_000).toISOString();
  const ticket = (id: number, values: Record<string, unknown> = {}) => {
    db.prepare(
      `INSERT INTO tickets(id,title,type,status,raw_requirement,specification,execution_plan,open_questions,workflow_name,created_at,updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
    ).run(
      id,
      `Ticket ${id}`,
      "task",
      values.status || "closed",
      "",
      "",
      "",
      values.openQuestions || "",
      values.workflow || "task-implementation",
      values.createdAt || at(100),
      at(1),
    );
  };
  const event = (
    ticketId: number,
    type: string,
    when: string,
    payload: Record<string, unknown> = {},
  ) => {
    db.prepare(
      "INSERT INTO ticket_events(ticket_id,type,actor,payload,created_at) VALUES (?,?,?,?,?)",
    ).run(ticketId, type, "agent", JSON.stringify(payload), when);
  };
  const close = () => {
    db.close();
    if (previous === undefined) delete process.env.VIBE_KANBAN_DB;
    else process.env.VIBE_KANBAN_DB = previous;
    rmSync(directory, { recursive: true, force: true });
  };
  return { db, at, ticket, event, close };
}

test("the board measures its own process from the events tickets already record", () => {
  const { db, at, ticket, event, close } = setup();
  try {
    // Two tickets that went the whole way, one of which bounced at local review.
    ticket(1, { createdAt: at(100) });
    event(1, "ticket.approved", at(90));
    event(1, "ticket.implementation_started", at(80));
    event(1, "ticket.review_requested", at(70));
    event(1, "ticket.closed", at(60));

    ticket(2, { createdAt: at(50) });
    event(2, "ticket.approved", at(48));
    event(2, "ticket.implementation_started", at(40));
    event(2, "ticket.local_review", at(30), { status: "changes_requested" });
    event(2, "ticket.review_requested", at(28));
    event(2, "ticket.closed", at(20));

    // One still waiting on a person, which is what "blocked" should mean.
    ticket(3, {
      status: "hold",
      openQuestions: "## Requirement\n\n- Which separator?",
      createdAt: at(10),
    });

    const value = workflowTelemetry(db);
    assert.equal(value.tickets, 3);
    assert.deepEqual(value.stages.intakeToApproval, {
      medianHours: 6,
      samples: 2,
    });
    assert.equal(value.stages.approvalToStart.samples, 2);
    assert.equal(
      value.stages.startToReview.medianHours,
      11,
      "one ticket took 10 hours and the other 12",
    );
    assert.deepEqual(value.localReview, {
      reviewed: 1,
      bounced: 1,
      bounceRate: 1,
    });
    assert.equal(value.nowBlocked, 1);
    assert.equal(value.withOpenQuestions, 1);
    assert.deepEqual(value.workflows, [
      { name: "task-implementation", tickets: 3 },
    ]);

    assert.match(
      telemetrySummary(value),
      /Intake to approval: median 6 hours over 2 tickets/,
    );
    assert.match(telemetrySummary(value), /bounced 1 of 1 reviewed tickets/);
  } finally {
    close();
  }
});

test("an empty board reports nothing rather than dividing by zero", () => {
  const { db, close } = setup();
  try {
    const value = workflowTelemetry(db);
    assert.equal(value.tickets, 0);
    assert.equal(value.localReview.bounceRate, 0);
    assert.deepEqual(value.stages.startToReview, {
      medianHours: 0,
      samples: 0,
    });
    assert.match(telemetrySummary(value), /No ticket recorded a workflow/);
  } finally {
    close();
  }
});

test("the window excludes what is older than it", () => {
  const { db, at, ticket, event, close } = setup();
  try {
    ticket(1, { createdAt: at(24 * 120) });
    event(1, "ticket.approved", at(24 * 119));
    assert.equal(workflowTelemetry(db, { since: 90 }).tickets, 0);
    assert.equal(workflowTelemetry(db, { since: 200 }).tickets, 1);
  } finally {
    close();
  }
});
