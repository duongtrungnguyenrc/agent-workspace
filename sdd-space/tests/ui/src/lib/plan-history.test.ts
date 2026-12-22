import assert from "node:assert/strict";
import { test } from "node:test";
import {
  buildPlanTimeline,
  formatVersionBadge,
  reasonTone,
  reasonTypeLabel,
} from "../../../../ui/src/lib/plan-history.ts";

test("PV-9: plan history view-model orders versions newest first, highlights reasons, and marks legacy untracked versions", () => {
  assert.equal(reasonTypeLabel("ticket.plan_changes_requested"), "Plan changes requested");
  assert.equal(reasonTypeLabel("ticket.user_commented"), "User comment");
  assert.equal(reasonTypeLabel("ticket.question_answered"), "Question answered");
  assert.equal(reasonTypeLabel("ticket.local_review_changes_requested"), "Local review feedback");
  assert.equal(reasonTypeLabel("agent.rationale"), "Agent rationale");

  assert.equal(reasonTone("ticket.plan_changes_requested"), "orange");
  assert.equal(reasonTone("ticket.user_commented"), "amber");
  assert.equal(reasonTone("ticket.question_answered"), "amber");
  assert.equal(reasonTone("agent.rationale"), "violet");

  assert.deepEqual(formatVersionBadge(0, 0), {
    versionLabel: null,
    pendingLabel: null,
    isRevised: false,
    hasPending: false,
  });
  assert.deepEqual(formatVersionBadge(3, 2), {
    versionLabel: "v3",
    pendingLabel: "2 feedback",
    isRevised: true,
    hasPending: true,
  });

  const timeline = buildPlanTimeline(
    [
      {
        id: 1,
        version: 1,
        actor: "agent",
        created_at: "2026-01-01T00:00:00.000Z",
        kinds: ["specification", "execution_plan"],
        revision_ids: [1, 2],
        approved: false,
        rationale: null,
        reasons: [],
        legacy_untracked: false,
      },
      {
        id: 2,
        version: 2,
        actor: "unknown",
        created_at: "2026-01-02T00:00:00.000Z",
        kinds: ["execution_plan"],
        revision_ids: [3],
        approved: false,
        rationale: null,
        reasons: [],
        legacy_untracked: true,
      },
      {
        id: 3,
        version: 3,
        actor: "agent",
        created_at: "2026-01-03T00:00:00.000Z",
        kinds: ["execution_plan"],
        revision_ids: [4],
        approved: true,
        rationale: "Split API and UI steps",
        reasons: [
          {
            kind: "feedback",
            event_id: 42,
            type: "ticket.plan_changes_requested",
            actor: "user",
            text: "Add rollback check",
            created_at: "2026-01-03T00:00:00.000Z",
          },
          {
            kind: "rationale",
            event_id: null,
            type: "agent.rationale",
            actor: "agent",
            text: "Split API and UI steps",
            created_at: "2026-01-03T00:00:00.000Z",
          },
        ],
        legacy_untracked: false,
      },
    ],
    [
      {
        event_id: 50,
        type: "ticket.user_commented",
        actor: "user",
        text: "Check timeout value",
        created_at: "2026-01-04T00:00:00.000Z",
      },
    ],
  );

  assert.equal(timeline.pending.length, 1);
  assert.equal(timeline.pending[0].label, "User comment");
  assert.equal(timeline.pending[0].tone, "amber");
  assert.deepEqual(
    timeline.versions.map((entry) => entry.version),
    [3, 2, 1],
  );
  assert.equal(timeline.versions[0].fallbackMessage, null);
  assert.equal(timeline.versions[0].displayReasons[0].label, "Plan changes requested");
  assert.equal(timeline.versions[0].displayReasons[0].tone, "orange");
  assert.equal(timeline.versions[1].fallbackMessage, "Recorded before revision reasons");
  assert.equal(timeline.versions[2].fallbackMessage, null);
});
