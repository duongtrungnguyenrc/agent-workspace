import { Button } from "@/components/ui/button";
import type { ReactNode } from "react";
import { runState, type SddInbox } from "@/lib/sdd-review";

const columns = [
  ["inbox", "Inbox"],
  ["analyzing", "Analyzing"],
  ["needs_approval", "Needs approval"],
  ["ready", "Ready"],
  ["executing", "Executing"],
  ["review_delivery", "Review and delivery"],
  ["done", "Done"],
  ["blocked", "Blocked"],
  ["failed", "Failed"],
  ["cancelled", "Cancelled"],
] as const satisfies ReadonlyArray<[SddInbox["runs"][number]["stage"], string]>;

export function SddWorkflowBoard({
  inbox,
  selected,
  onRun,
  onItem,
}: {
  inbox: SddInbox;
  selected: { kind: "run" | "item"; id: string } | null;
  onRun: (id: string) => void;
  onItem: (id: string) => void;
}) {
  return (
    <div
      role="region"
      aria-label="Workflow stages"
      tabIndex={0}
      className="max-w-full min-w-0 overflow-x-auto rounded-lg focus-visible:outline-2 focus-visible:outline-ring"
    >
      <div className="grid grid-flow-col auto-cols-[minmax(13rem,1fr)] gap-3 pb-2">
        {columns.map(([stage, title]) => {
          const runs = inbox.runs.filter((entry) => entry.stage === stage);
          const items = stage === "inbox" ? inbox.unstarted : [];
          if (stage === "cancelled" && !runs.length) return null;
          return (
            <section
              key={stage}
              aria-label={title}
              className="min-h-20 min-w-0 rounded-lg border bg-muted/30"
            >
              <h2 className="flex items-center justify-between gap-2 border-b px-3 py-2 text-sm font-semibold">
                {title}
                <span className="text-xs font-normal tabular-nums text-muted-foreground">
                  {runs.length + items.length}
                </span>
              </h2>
              {runs.length || items.length ? (
                <ul className="grid max-h-[24rem] gap-2 overflow-y-auto p-2">
                  {items.map(({ ref, title, sourceCount }) => (
                    <li key={ref.id}>
                      <BoardCard
                        title={title}
                        selected={
                          selected?.kind === "item" && selected.id === ref.id
                        }
                        onClick={() => onItem(ref.id)}
                      >
                        <span>
                          Awaiting a run
                          {sourceCount
                            ? ` · ${sourceCount} source${sourceCount === 1 ? "" : "s"}`
                            : ""}
                        </span>
                      </BoardCard>
                    </li>
                  ))}
                  {runs.map(({ run, title, assignment }) => (
                    <li key={run.id}>
                      <BoardCard
                        title={title}
                        selected={
                          selected?.kind === "run" && selected.id === run.id
                        }
                        onClick={() => onRun(run.id)}
                      >
                        <span className="break-all">
                          {runState(run.state)} · {run.step}
                        </span>
                        {assignment?.expired ? (
                          <span className="text-destructive">
                            Approval window expired
                          </span>
                        ) : assignment?.assignee ? (
                          <span className="break-all">
                            Assigned to {assignment.assignee}
                          </span>
                        ) : null}
                      </BoardCard>
                    </li>
                  ))}
                </ul>
              ) : null}
            </section>
          );
        })}
      </div>
    </div>
  );
}

function BoardCard({
  title,
  selected,
  onClick,
  children,
}: {
  title: string;
  selected: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <Button
      variant={selected ? "secondary" : "outline"}
      aria-current={selected ? "true" : undefined}
      className="h-auto w-full min-w-0 flex-col items-start gap-1 whitespace-normal p-3 text-left"
      onClick={onClick}
    >
      <span className="max-w-full break-words font-medium">{title}</span>
      <span className="grid w-full min-w-0 gap-1 text-xs font-normal text-muted-foreground">
        {children}
      </span>
    </Button>
  );
}
