import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { api } from "@/lib/api";

interface Trace {
  cursor: number;
  phase_id: string;
  agent_id: string;
  parent_agent_id: string | null;
  step_id: string | null;
  hook_event: string;
  tool_name: string | null;
  gate_name: string | null;
  outcome: string;
  token_usage: Record<string, number> | null;
}

interface Checkpoint {
  phase: string;
  checkout?: string;
  pull_request_url?: string;
  gate?: { id?: number; name: string; state: string; target_ref: string };
}

const phases = ["intake", "sdd", "tdd", "deliver", "completed"];
const phaseLabel: Record<string, string> = {
  intake: "Intake",
  sdd: "SDD",
  tdd: "TDD implementation",
  deliver: "Deliver",
  completed: "Completed",
};
const gateLabel: Record<string, string> = {
  sdd_review: "Specification review",
  local_review: "Local review",
  pr_review: "Pull request review",
};

export function WorkflowExecution({ ticketId }: { ticketId: number }) {
  const [run, setRun] = useState<string>();
  const [checkpoint, setCheckpoint] = useState<Checkpoint>();
  const [traces, setTraces] = useState<Trace[]>([]);
  const [connection, setConnection] = useState("Connecting");
  const [deciding, setDeciding] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    const controller = new AbortController();
    let stream: EventSource | undefined;
    api
      .ticketWorkflowRun(ticketId, controller.signal)
      .then((result) => {
        if (!result || controller.signal.aborted) return;
        setRun(result.id);
        stream = new EventSource(`/api/workflow-runs/${result.id}/trace`);
        stream.onopen = () => setConnection("Live");
        stream.onerror = () => setConnection("Reconnecting");
        stream.addEventListener("checkpoint", (event) => setCheckpoint(JSON.parse(event.data)));
        stream.addEventListener("trace", (event) => {
          const row = JSON.parse(event.data) as Trace;
          setTraces((previous) => (previous.at(-1)?.cursor === row.cursor ? previous : [...previous, row].slice(-500)));
        });
      })
      .catch((err) => {
        if (!controller.signal.aborted) setError(err.message);
      });
    return () => {
      controller.abort();
      stream?.close();
    };
  }, [ticketId]);

  if (error && !run)
    return (
      <p role="alert" className="text-sm text-destructive">
        {error}
      </p>
    );
  if (!run) return null;
  const gate = checkpoint?.gate;
  const decide = async (decision: "approve" | "reject") => {
    if (!gate?.id) return;
    setError("");
    setDeciding(true);
    try {
      const decided = await api.decideWorkflowGate(run, gate.id, gate.target_ref, decision);
      setCheckpoint((previous) =>
        previous && previous.gate?.id === gate.id ? { ...previous, gate: decided } : previous,
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : "The decision could not be saved");
    } finally {
      setDeciding(false);
    }
  };

  return (
    <section aria-label="Workflow execution" className="grid gap-3 rounded-xl border bg-card p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="font-semibold">Workflow execution</h2>
        <span role="status" className="text-xs text-muted-foreground">
          {connection}
        </span>
      </div>
      {gate && (
        <div className="grid gap-2 rounded-md border p-3 text-sm">
          <p>
            {gateLabel[gate.name] ?? gate.name} · {gate.state.replaceAll("_", " ")}
          </p>
          {gate.name === "local_review" && (
            <div className="grid gap-1 break-all font-mono text-xs">
              {checkpoint?.checkout && <code>{checkpoint.checkout}</code>}
              <code>{gate.target_ref}</code>
            </div>
          )}
          {gate.name === "pr_review" && checkpoint?.pull_request_url && (
            <a className="text-primary underline" href={checkpoint.pull_request_url} target="_blank" rel="noreferrer">
              Open pull request
            </a>
          )}
          {gate.id && gate.state === "waiting" && (
            <div className="flex flex-wrap gap-2">
              <Button size="sm" disabled={deciding} onClick={() => void decide("approve")}>
                Approve
              </Button>
              <Button size="sm" variant="outline" disabled={deciding} onClick={() => void decide("reject")}>
                Reject
              </Button>
            </div>
          )}
        </div>
      )}
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
      <div className="grid gap-1">
        {phases.map((phase) => {
          const rows = traces.filter((row) => row.phase_id === phase);
          const agents = new Map(rows.map((row) => [row.agent_id, row.parent_agent_id]));
          const steps = [...new Set(rows.filter((row) => row.step_id).map((row) => row.step_id))];
          const active = checkpoint?.phase === phase;
          return (
            <details key={phase} className="rounded-md border px-3 py-2 text-sm">
              <summary className="cursor-pointer font-medium" aria-current={active ? "step" : undefined}>
                {phaseLabel[phase]}
                {active && " · Current"}
                {steps.length > 0 && ` · ${steps.length} steps`}
              </summary>
              {rows.length === 0 && <p className="mt-2 text-muted-foreground">No events recorded</p>}
              <ul className="mt-2 grid gap-2">
                {[...agents].map(([agent, parent]) => (
                  <li key={agent} className={parent ? "ml-4 border-l pl-2" : ""}>
                    <span className="font-medium">{agent}</span>
                    {parent && <span className="text-muted-foreground"> · Parent {parent}</span>}
                    <ul className="ml-2 mt-1 grid gap-1 border-l pl-3 text-muted-foreground">
                      {rows
                        .filter((row) => row.agent_id === agent)
                        .map((row) => (
                          <li key={row.cursor}>
                            {row.step_id && `${row.step_id} · `}
                            {row.tool_name ?? row.gate_name ?? row.hook_event} · {row.outcome}
                            {row.token_usage && ` · ${Object.values(row.token_usage).join(" / ")} tokens`}
                          </li>
                        ))}
                    </ul>
                  </li>
                ))}
              </ul>
            </details>
          );
        })}
      </div>
    </section>
  );
}
