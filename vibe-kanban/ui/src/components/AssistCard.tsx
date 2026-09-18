import { useCallback, useEffect, useState } from "react";
import { LoaderCircleIcon, SparklesIcon, XIcon } from "lucide-react";
import { api } from "../lib/api";
import type { AssistSuggestion } from "../types/workspace";
import { Badge } from "./Badge";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

const SEVERITY: Record<string, string> = {
  high: "rose",
  medium: "amber",
  low: "neutral",
};

/**
 * A model's opinion, shown as something a person decides about. It never changes anything on its own: accepting closes
 * the card, and where an answer can be applied the caller does it, so there is always a human between the two.
 */
export function AssistCard({
  subjectType,
  subjectId,
  kind,
  label,
  requestBody,
  autoLoad = true,
  onAccept,
  onError,
  className,
}: {
  subjectType: string;
  subjectId: string | number;
  kind: string;
  label: string;
  requestBody: Record<string, unknown>;
  autoLoad?: boolean;
  onAccept?: (suggestion: AssistSuggestion) => void;
  onError?: (message: string) => void;
  className?: string;
}) {
  const [suggestion, setSuggestion] = useState<AssistSuggestion | null>(null);
  const [available, setAvailable] = useState(true);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const value = await api.assistSuggestions(subjectType, subjectId, kind);
      setAvailable(value.available);
      setSuggestion(value.suggestions[0] || null);
    } catch {
      setAvailable(false);
    }
  }, [subjectType, subjectId, kind]);

  useEffect(() => {
    if (autoLoad) void load();
  }, [autoLoad, load]);

  const ask = async () => {
    setBusy(true);
    try {
      setSuggestion(await api.askAssist(kind, requestBody));
    } catch (error) {
      onError?.(error instanceof Error ? error.message : `${label} failed`);
    } finally {
      setBusy(false);
    }
  };

  const resolve = async (decision: "accept" | "dismiss") => {
    if (!suggestion) return;
    setBusy(true);
    try {
      await api.resolveAssist(suggestion.id, decision);
      if (decision === "accept") onAccept?.(suggestion);
      setSuggestion(null);
    } catch (error) {
      onError?.(
        error instanceof Error
          ? error.message
          : "Could not close the suggestion",
      );
    } finally {
      setBusy(false);
    }
  };

  if (!available) return null;

  if (!suggestion) {
    return (
      <Button
        variant="outline"
        size="sm"
        className={cn("justify-self-start", className)}
        disabled={busy}
        onClick={ask}
      >
        {busy ? (
          <LoaderCircleIcon className="animate-spin" />
        ) : (
          <SparklesIcon />
        )}{" "}
        {label}
      </Button>
    );
  }

  const findings: Array<{
    severity?: string;
    text: string;
    file?: string;
    stage?: string;
    change?: string;
  }> = Array.isArray(suggestion.payload.findings)
    ? suggestion.payload.findings
    : [];
  const missing: string[] = Array.isArray(suggestion.payload.missing)
    ? suggestion.payload.missing
    : [];
  const evidence: string[] = Array.isArray(suggestion.payload.evidence)
    ? suggestion.payload.evidence
    : [];
  const confidence =
    typeof suggestion.payload.confidence === "string"
      ? suggestion.payload.confidence
      : "";

  return (
    <div
      className={cn(
        "grid gap-2 rounded-xl border border-violet-500/30 bg-violet-500/5 p-3",
        className,
      )}
    >
      <div className="flex items-start gap-2">
        <SparklesIcon className="mt-0.5 size-4 shrink-0 text-violet-600 dark:text-violet-400" />
        <div className="min-w-0 flex-1">
          <p className="m-0 text-sm leading-6 break-words">
            {suggestion.title}
          </p>
          {suggestion.body ? (
            <p className="m-0 mt-1 text-sm leading-6 text-muted-foreground break-words">
              {suggestion.body}
            </p>
          ) : null}
        </div>
        <button
          type="button"
          aria-label="Dismiss the suggestion"
          className="text-muted-foreground hover:text-foreground"
          disabled={busy}
          onClick={() => resolve("dismiss")}
        >
          <XIcon className="size-3.5" />
        </button>
      </div>

      {findings.length ? (
        <ul className="m-0 grid list-none gap-1 p-0 pl-6">
          {findings.map((finding, index) => (
            <li
              className="flex items-start gap-2 text-xs"
              key={`${finding.text}-${index}`}
            >
              {finding.severity ? (
                <Badge tone={SEVERITY[finding.severity] || "neutral"}>
                  {finding.severity}
                </Badge>
              ) : null}
              <span className="min-w-0 break-words">
                {finding.file || finding.stage ? (
                  <code className="mr-1 text-[11px]">
                    {finding.file || finding.stage}
                  </code>
                ) : null}
                {finding.text}
                {finding.change ? (
                  <span className="text-muted-foreground">
                    {" "}
                    · {finding.change}
                  </span>
                ) : null}
              </span>
            </li>
          ))}
        </ul>
      ) : null}

      {missing.length ? (
        <ul className="m-0 grid list-disc gap-1 pl-10 text-xs text-muted-foreground">
          {missing.map((item) => (
            <li key={item}>{item}</li>
          ))}
        </ul>
      ) : null}

      <div className="flex flex-wrap items-center gap-2 pl-6">
        {confidence ? (
          <Badge
            tone={
              confidence === "high"
                ? "emerald"
                : confidence === "medium"
                  ? "amber"
                  : "neutral"
            }
          >
            {confidence} confidence
          </Badge>
        ) : null}
        {evidence.map((item) => (
          <code
            className="rounded bg-muted px-1.5 py-0.5 text-[11px]"
            key={item}
          >
            {item}
          </code>
        ))}
        <span className="ml-auto flex items-center gap-2">
          {onAccept ? (
            <Button size="sm" disabled={busy} onClick={() => resolve("accept")}>
              Use this
            </Button>
          ) : null}
          <Button size="sm" variant="ghost" disabled={busy} onClick={ask}>
            {busy ? <LoaderCircleIcon className="animate-spin" /> : null} Ask
            again
          </Button>
        </span>
      </div>
      <span className="pl-6 text-[11px] text-muted-foreground">
        Suggested by {suggestion.modelId || "the configured model"}. Nothing
        changes until you act on it.
      </span>
    </div>
  );
}
