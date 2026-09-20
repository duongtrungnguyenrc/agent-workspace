import { useEffect, useState } from "react";
import { GitBranchIcon } from "lucide-react";
import { api } from "../lib/api";
import type { AssistSuggestion } from "../types/workspace";
import { Badge } from "./Badge";

/**
 * What the elector decided about this ticket, for the people watching.
 *
 * The point of agent-first work is that nobody had to choose the shape of it — so the shape has to be visible, or
 * monitoring means watching output with no idea what was intended. Read-only: the gates a person approves at are
 * further along, and this is not one of them.
 */
export function ElectionNote({
  ticketId,
  refreshKey,
}: {
  ticketId: number;
  /** Changes when the ticket does, since a dispatch is when a decision appears. */
  refreshKey?: string | number;
}) {
  const [decision, setDecision] = useState<AssistSuggestion | null>(null);

  useEffect(() => {
    let cancelled = false;
    api
      .assistSuggestions("ticket", ticketId, "work-election")
      .then((value) => {
        if (!cancelled) setDecision(value.suggestions[0] || null);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [ticketId, refreshKey]);

  if (!decision) return null;
  const payload = (decision.payload || {}) as {
    kind?: string;
    workflow?: string | null;
    specialists?: { key: string; focus: string }[];
  };
  const specialists = payload.specialists || [];

  return (
    <div className="grid gap-2 rounded-lg border border-dashed px-3 py-2">
      <span className="flex flex-wrap items-center gap-2 text-xs font-semibold">
        <GitBranchIcon className="size-3.5 shrink-0 text-primary" />
        {decision.title}
        {payload.kind ? <Badge tone="sky">{payload.kind}</Badge> : null}
        {payload.workflow ? (
          <Badge tone="neutral">{payload.workflow}</Badge>
        ) : null}
      </span>
      {decision.body ? (
        <p className="m-0 text-xs text-muted-foreground">{decision.body}</p>
      ) : null}
      {specialists.length ? (
        <ul className="m-0 grid list-none gap-1 p-0">
          {specialists.map((specialist) => (
            <li className="text-xs text-muted-foreground" key={specialist.key}>
              <code className="font-mono text-[11px] text-foreground/80">
                {specialist.key}
              </code>{" "}
              — {specialist.focus}
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
