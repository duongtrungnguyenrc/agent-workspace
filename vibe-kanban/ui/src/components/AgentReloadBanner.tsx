import { useCallback, useEffect, useState } from "react";
import { RefreshCwIcon, XIcon } from "lucide-react";
import { api } from "../lib/api";
import type { AgentReloadReminder } from "../types/workspace";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { cn } from "@/lib/utils";
import { Badge } from "./Badge";

/**
 * Agents read the installed skills when their session starts, so a skill that was added, removed, or renamed is
 * invisible to a session that is already running. This reminder says so until the user confirms they reloaded.
 */
export function AgentReloadBanner({
  refreshKey,
  onOpenSkills,
  onOpenWorkflows,
}: {
  refreshKey: number;
  onOpenSkills: () => void;
  onOpenWorkflows: () => void;
}) {
  const [reminder, setReminder] = useState<AgentReloadReminder | null>(null);

  useEffect(() => {
    let cancelled = false;
    api
      .workspace()
      .then((status) => {
        if (!cancelled) setReminder(status.reminder);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [refreshKey]);

  const acknowledge = useCallback(async () => {
    try {
      const status = await api.acknowledgeWorkspace();
      setReminder(status.reminder);
    } catch {
      setReminder(null);
    }
  }, []);

  if (!reminder || !reminder.revisions.length) return null;

  const skills = reminder.skills;
  const workflows = reminder.workflows;
  const restart = reminder.needs_restart;

  return (
    <Card
      className={cn(
        "mb-4 gap-2 border-l-[3px] px-4 py-3",
        restart
          ? "border-l-orange-500 bg-orange-500/5"
          : "border-l-sky-500 bg-sky-500/5",
      )}
      role="status"
    >
      <div className="flex items-start justify-between gap-3">
        <p className="m-0 flex items-center gap-1.5 text-sm font-semibold">
          <RefreshCwIcon
            className={cn(
              "size-4",
              restart
                ? "text-orange-600 dark:text-orange-400"
                : "text-sky-600 dark:text-sky-400",
            )}
          />
          {restart
            ? "Reload your agent to pick up the new skill list"
            : "Workspace changed since your agent started"}
        </p>
        <Button
          variant="ghost"
          size="icon-xs"
          aria-label="Dismiss"
          onClick={acknowledge}
        >
          <XIcon />
        </Button>
      </div>
      <p className="m-0 text-sm leading-6 text-foreground/80">
        {restart
          ? "A skill was added or removed. An agent session lists its skills when it starts, so restart the agent (new Claude Code or Codex session, or reload the VS Code window) before asking it to use them."
          : "Edited skill content is read the next time an agent uses that skill, and workflows are read per command, so no restart is needed. Restart only if the agent does not seem to see the change."}
      </p>
      <div className="flex flex-wrap items-center gap-1.5">
        {skills.map((name) => (
          <button key={`skill-${name}`} type="button" onClick={onOpenSkills}>
            <Badge tone="teal">skill {name}</Badge>
          </button>
        ))}
        {workflows.map((name) => (
          <button
            key={`workflow-${name}`}
            type="button"
            onClick={onOpenWorkflows}
          >
            <Badge tone="violet">workflow {name}</Badge>
          </button>
        ))}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-xs text-muted-foreground">
          A task that is already running picks the change up with{" "}
          <code className="font-mono text-[11px]">
            pnpm -s vk reload &lt;task-id&gt;
          </code>
          .
        </span>
        <Button
          variant="outline"
          size="xs"
          className="ml-auto"
          onClick={acknowledge}
        >
          I reloaded the agent
        </Button>
      </div>
    </Card>
  );
}
