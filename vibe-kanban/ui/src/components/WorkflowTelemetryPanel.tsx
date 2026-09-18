import { useEffect, useState } from "react";
import { GaugeIcon } from "lucide-react";
import { api } from "../lib/api";
import type { WorkflowTelemetry } from "../types/workspace";
import { AssistCard } from "./AssistCard";
import { Badge } from "./Badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";

const hours = (value: number) =>
  value >= 48 ? `${Math.round(value / 24)}d` : `${value}h`;

/** What this workflow costs in practice, from the events tickets already record, and what a model makes of it. */
export function WorkflowTelemetryPanel({
  name,
  onError,
}: {
  name: string;
  onError: (message: string) => void;
}) {
  const [telemetry, setTelemetry] = useState<WorkflowTelemetry | null>(null);

  useEffect(() => {
    let cancelled = false;
    api
      .workflowTelemetry()
      .then((value) => {
        if (!cancelled) setTelemetry(value);
      })
      .catch(() => {
        if (!cancelled) setTelemetry(null);
      });
    return () => {
      cancelled = true;
    };
  }, [name]);

  if (!telemetry) return null;

  const stages: Array<[string, { medianHours: number; samples: number }]> = [
    ["Intake to approval", telemetry.stages.intakeToApproval],
    ["Approval to start", telemetry.stages.approvalToStart],
    ["Start to review", telemetry.stages.startToReview],
    ["Review to close", telemetry.stages.reviewToClose],
  ];

  return (
    <Card className="gap-3 py-4">
      <CardHeader className="px-4">
        <CardTitle className="flex items-center gap-2 text-sm">
          <GaugeIcon className="size-4 text-primary" />
          How this process runs
          <Badge tone="neutral">
            {telemetry.tickets} tickets · {telemetry.since} days
          </Badge>
        </CardTitle>
      </CardHeader>
      <CardContent className="grid gap-3 px-4">
        {telemetry.tickets ? (
          <>
            <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-4">
              {stages.map(([label, entry]) => (
                <div className="rounded-lg border p-2" key={label}>
                  <p className="m-0 text-lg font-semibold tabular-nums">
                    {entry.samples ? hours(entry.medianHours) : "—"}
                  </p>
                  <p className="m-0 text-[11px] text-muted-foreground">
                    {label}
                  </p>
                  <p className="m-0 text-[11px] text-muted-foreground">
                    {entry.samples} ticket{entry.samples === 1 ? "" : "s"}
                  </p>
                </div>
              ))}
            </div>
            <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
              <Badge
                tone={
                  telemetry.localReview.bounceRate > 0.3 ? "rose" : "neutral"
                }
              >
                {telemetry.localReview.bounced} of{" "}
                {telemetry.localReview.reviewed} bounced at local review
              </Badge>
              <Badge tone={telemetry.nowBlocked ? "amber" : "neutral"}>
                {telemetry.nowBlocked} on hold now
              </Badge>
              <Badge tone={telemetry.withOpenQuestions ? "amber" : "neutral"}>
                {telemetry.withOpenQuestions} with open questions
              </Badge>
            </div>
            <AssistCard
              subjectType="workflow"
              subjectId={name}
              kind="workflow-review"
              label="Suggest changes from these numbers"
              requestBody={{ name }}
              onError={onError}
            />
          </>
        ) : (
          <p className="m-0 text-sm text-muted-foreground">
            No tickets moved in this window yet, so there is nothing to measure.
          </p>
        )}
      </CardContent>
    </Card>
  );
}
