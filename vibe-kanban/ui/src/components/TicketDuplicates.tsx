import { useEffect, useState } from "react";
import { CopyIcon } from "lucide-react";
import { api } from "../lib/api";
import { Badge } from "./Badge";
import { Button } from "@/components/ui/button";

type Match = {
  ticketId: number;
  score: number;
  title?: string;
  status?: string;
};

/** Work already open that means the same thing. Shown, never enforced: two similar tickets are sometimes both right. */
export function TicketDuplicates({
  ticketId,
  onOpen,
}: {
  ticketId: number;
  onOpen: (id: number) => void;
}) {
  const [matches, setMatches] = useState<Match[]>([]);

  useEffect(() => {
    let cancelled = false;
    api
      .duplicateTickets(ticketId)
      .then((value) => {
        if (!cancelled) setMatches(value.available ? value.matches : []);
      })
      .catch(() => {
        if (!cancelled) setMatches([]);
      });
    return () => {
      cancelled = true;
    };
  }, [ticketId]);

  if (!matches.length) return null;

  return (
    <div className="flex flex-wrap items-center gap-2 rounded-xl border border-sky-500/30 bg-sky-500/5 px-3 py-2 text-xs">
      <CopyIcon className="size-3.5 shrink-0 text-sky-600 dark:text-sky-400" />
      <span>Similar work is already open:</span>
      {matches.map((match) => (
        <Button
          key={match.ticketId}
          size="sm"
          variant="outline"
          className="h-6 rounded-full px-2 text-[11px]"
          onClick={() => onOpen(match.ticketId)}
        >
          VK-{match.ticketId}{" "}
          {match.title ? (
            <span className="ml-1 max-w-40 truncate">{match.title}</span>
          ) : null}
          <Badge tone="neutral" className="ml-1 px-1 py-0">
            {Math.round(match.score * 100)}%
          </Badge>
        </Button>
      ))}
    </div>
  );
}
