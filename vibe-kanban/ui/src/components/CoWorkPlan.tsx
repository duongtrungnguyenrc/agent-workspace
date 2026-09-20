import { useState } from "react";
import { PlusIcon, SplitIcon, Trash2Icon } from "lucide-react";
import { api } from "../lib/api";
import { mutedTextClass } from "../lib/styles";
import type { CoworkPart, TicketCowork } from "../types/workspace";
import { Badge } from "./Badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";

const STATUSES: CoworkPart["status"][] = [
  "todo",
  "doing",
  "blocked",
  "review",
  "done",
];

const TONE: Record<string, "emerald" | "amber" | "neutral"> = {
  doing: "amber",
  blocked: "amber",
  done: "emerald",
};

/** How far along a side is, in the one form both machines can agree on. */
function Progress({ value }: { value: number }) {
  return (
    <span className="block h-1 w-full overflow-hidden rounded-full bg-muted">
      <span
        className="block h-full rounded-full bg-primary transition-[width]"
        style={{ width: `${Math.max(0, Math.min(100, value))}%` }}
      />
    </span>
  );
}

/**
 * The work divided, and how far each side has got.
 *
 * The layer that makes two independent workspaces trackable from each other. Neither can see into the other, so
 * what stands in for looking is this: a flat list of parts, each belonging to one workspace by its code, plus
 * what each side's own ticket says about itself — its status and its progress, taken from the ticket rather than
 * from anybody remembering to report it.
 *
 * Deliberately not a shared task tree. Two workspaces agreeing on ordering and parentage across a link that is
 * offline half the time is a distributed data structure; this needs to answer "who is doing what, and how far
 * along", and a flat list whose items merge by the clock answers it in a few lines and converges on its own.
 */
export function CoWorkPlan({
  link,
  ticketId,
  selfCode,
  selfState,
  onError,
  onChanged,
  onDivided,
}: {
  link: TicketCowork;
  ticketId: number;
  /** This workspace's own code, which is what "mine" means in a list both sides hold. */
  selfCode: string;
  /** This side's own ticket, so the two bars measure the same thing rather than nearly the same thing. */
  selfState: { status?: string; progress?: number };
  onError: (message: string) => void;
  onChanged: () => void;
  /** What the agent said about the split, so the panel can show it once rather than only in the conversation. */
  onDivided: (reason: string) => void;
}) {
  const [title, setTitle] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const parts = link.parts || [];
  const theirs = link.theirState || {};

  const act = async (id: string, run: () => Promise<unknown>) => {
    setBusy(id);
    try {
      await run();
      onChanged();
    } catch (err) {
      onError(err instanceof Error ? err.message : "Could not save that");
    } finally {
      setBusy(null);
    }
  };

  const mine = (part: CoworkPart) =>
    !part.ownerCode || part.ownerCode === selfCode;

  return (
    <div className="grid gap-2 rounded-lg border p-2.5">
      <div className="grid gap-1.5 sm:grid-cols-2">
        {/* Each side's own ticket, in its own terms: this is what tracking the other half comes down to. */}
        <div className="grid gap-1">
          <span className="flex items-center justify-between text-[11px] font-semibold">
            This side
            <span className="font-normal text-muted-foreground">
              {selfState.status || link.status}
              {typeof selfState.progress === "number"
                ? ` · ${selfState.progress}%`
                : ""}
            </span>
          </span>
          <Progress value={selfState.progress || 0} />
        </div>
        <div className="grid gap-1">
          <span className="flex items-center justify-between text-[11px] font-semibold">
            {link.peerName}
            <span className="font-normal text-muted-foreground">
              {theirs.agentRunning
                ? "agent running"
                : theirs.status || (link.online ? "idle" : "not answering")}
              {typeof theirs.progress === "number"
                ? ` · ${theirs.progress}%`
                : ""}
            </span>
          </span>
          <Progress value={theirs.progress || 0} />
        </div>
      </div>

      <div className="grid gap-1">
        {parts.length ? (
          parts.map((part) => (
            <div
              className="flex flex-wrap items-center gap-1.5 rounded border px-2 py-1.5"
              key={part.id}
            >
              <Badge tone={mine(part) ? "neutral" : "sky"}>
                {mine(part) ? "mine" : link.peerName}
              </Badge>
              <span className="min-w-0 flex-1 truncate text-xs">
                {part.title}
              </span>
              {mine(part) ? (
                <>
                  <Select
                    value={part.status}
                    onValueChange={(status) =>
                      act(part.id, () =>
                        api.saveCoworkPart(link.id, {
                          partId: part.id,
                          ownerCode: part.ownerCode || selfCode,
                          title: part.title,
                          status: status as CoworkPart["status"],
                          progress:
                            status === "done"
                              ? 100
                              : status === "todo"
                                ? 0
                                : part.progress,
                        }),
                      )
                    }
                  >
                    <SelectTrigger className="h-7 w-24 text-[11px]">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {STATUSES.map((status) => (
                        <SelectItem key={status} value={status}>
                          {status}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  <Button
                    size="icon-sm"
                    variant="ghost"
                    aria-label={`Remove ${part.title}`}
                    disabled={busy === part.id}
                    onClick={() =>
                      act(part.id, () =>
                        api.removeCoworkPart(link.id, part.id),
                      )
                    }
                  >
                    <Trash2Icon />
                  </Button>
                </>
              ) : (
                <Badge tone={TONE[part.status] || "neutral"}>
                  {part.status}
                  {part.progress ? ` · ${part.progress}%` : ""}
                </Badge>
              )}
            </div>
          ))
        ) : (
          <p className={`m-0 ${mutedTextClass}`}>
            Nothing divided up yet. Whoever writes a part says whose it is, and
            it reaches the other side at once.
          </p>
        )}
      </div>

      <form
        className="flex items-center gap-1.5"
        onSubmit={(event) => {
          event.preventDefault();
          const text = title.trim();
          if (!text) return;
          act("add", async () => {
            await api.saveCoworkPart(link.id, {
              ownerCode: selfCode,
              title: text,
            });
            setTitle("");
          });
        }}
      >
        <Input
          value={title}
          onChange={(event) => setTitle(event.target.value)}
          className="h-7 text-[11px]"
          placeholder="A part of the work, and it is yours"
        />
        <Button type="submit" size="icon-sm" disabled={busy === "add"}>
          <PlusIcon />
        </Button>
      </form>
      <Button
        size="sm"
        variant="outline"
        className="justify-self-start"
        disabled={busy === "divide" || !link.live}
        onClick={() =>
          act("divide", async () => {
            // An agent reads the ticket and what has been said, and proposes which half is whose.
            const decided = await api.divideCowork(ticketId);
            onDivided(decided.reason);
          })
        }
      >
        <SplitIcon /> {busy === "divide" ? "Deciding…" : "Divide the work"}
      </Button>
      <p className={`m-0 ${mutedTextClass}`}>
        An agent proposes which half is whose and says why in the conversation.
        Change or drop a part if it has it wrong — and a part you take on
        yourself is one you can honestly report progress on.
      </p>
    </div>
  );
}
