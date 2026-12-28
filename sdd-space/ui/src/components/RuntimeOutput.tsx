import { useEffect, useState } from "react";
import { Link } from "@tanstack/react-router";
import { ArrowUpRightIcon } from "lucide-react";
import { api } from "@/lib/api";
import type { RuntimeLog } from "@/lib/runtime-logs";

// MCP text and native additionalContext can contain JSON encoded inside JSON.
function formattedOutput(output: unknown) {
  return JSON.stringify(
    output,
    (key, value) => {
      if (typeof value === "string" && ["text", "additionalContext", "systemMessage"].includes(key)) {
        try {
          return JSON.parse(value);
        } catch {
          return value;
        }
      }
      return value;
    },
    2,
  );
}

export function RuntimeOutput({ row, height }: { row: RuntimeLog; height: number }) {
  const [raw, setRaw] = useState(false);
  const [response, setResponse] = useState<{ output: unknown }>();
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    api.runtimeLogDetail(row.id, controller.signal).then(
      (data) => {
        if (!controller.signal.aborted) setResponse(data);
      },
      (err) => {
        if (!controller.signal.aborted) setError(err.message || "Unable to load output");
      },
    );
    return () => controller.abort();
  }, [row.id, attempt]);
  return (
    <div
      id="runtime-output"
      role="region"
      aria-label={`Output for event #${row.id}`}
      style={{ height }}
      className="flex min-w-0 flex-col gap-2 border-b bg-muted/30 px-3 py-2 text-xs sm:px-4"
    >
      <div className="flex flex-wrap items-center gap-2">
        <strong>
          Output <span className="font-mono text-muted-foreground">#{row.id}</span>
        </strong>
        {row.ticket_id && (
          <Link
            className="inline-flex items-center gap-1 text-primary underline"
            to="/tickets/$ticketId"
            params={{ ticketId: String(row.ticket_id) }}
          >
            Open SDD-{row.ticket_id}
            <ArrowUpRightIcon className="size-3" />
          </Link>
        )}
        {response?.output != null && (
          <button
            type="button"
            className="ml-auto rounded border bg-background px-2 py-1 hover:bg-muted"
            onClick={() => setRaw(!raw)}
          >
            {raw ? "Formatted" : "Raw"}
          </button>
        )}
      </div>
      <div className="shrink-0 truncate font-mono text-muted-foreground">
        {row.created_at} · {row.duration_ms} ms {row.reason && " · " + row.reason}
      </div>
      {error ? (
        <div role="alert">
          {error}{" "}
          <button
            type="button"
            className="underline"
            onClick={() => {
              setError("");
              setAttempt(attempt + 1);
            }}
          >
            Retry
          </button>
        </div>
      ) : !response ? (
        <span role="status">Loading output…</span>
      ) : response.output === null ? (
        <span>No output was recorded for this event.</span>
      ) : (
        <pre
          tabIndex={0}
          className="min-h-0 flex-1 overflow-auto overscroll-contain whitespace-pre-wrap rounded-md border bg-background p-3 font-mono leading-5 [overflow-wrap:anywhere]"
        >
          {raw ? JSON.stringify(response.output) : formattedOutput(response.output)}
        </pre>
      )}
    </div>
  );
}
