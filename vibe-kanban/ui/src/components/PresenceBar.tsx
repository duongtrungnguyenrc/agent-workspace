import type { PresentMember } from "../types/workspace";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";

function initials(name: string) {
  const parts = name.trim().split(/\s+/).slice(0, 2);
  return parts.map((part) => part[0]?.toUpperCase() || "").join("") || "?";
}

function whereText(member: PresentMember) {
  if (member.view === "ticket" && member.ticketId)
    return `on ticket #${member.ticketId}`;
  if (member.view === "agent") return "in an agent session";
  const named: Record<string, string> = {
    board: "on the board",
    activity: "reading activity",
    instructions: "editing instructions",
    skills: "in skills",
    workflow: "in workflows",
    settings: "in settings",
    operations: "watching operations",
  };
  return named[member.view] || `in ${member.view}`;
}

export function MemberAvatar({
  member,
  size = "md",
}: {
  member: Pick<PresentMember, "displayName" | "color">;
  size?: "sm" | "md";
}) {
  return (
    <span
      className={`inline-grid shrink-0 place-items-center rounded-full font-semibold text-white ring-2 ring-background ${
        size === "sm" ? "size-5 text-[9px]" : "size-7 text-[11px]"
      }`}
      style={{
        backgroundColor: `var(--color-${member.color}-500, var(--color-primary))`,
      }}
    >
      {initials(member.displayName)}
    </span>
  );
}

/**
 * Who else is here, in the app bar. Hidden when you are the only one, because a workspace of one does not need to be
 * told it is a workspace of one.
 */
export function PresenceBar({
  members,
  selfId,
}: {
  members: PresentMember[];
  selfId?: string | null;
}) {
  const others = members.filter((member) => member.id !== selfId);
  if (!others.length) return null;
  const shown = others.slice(0, 4);

  return (
    <div
      className="flex items-center"
      aria-label={
        others.length === 1
          ? `${others[0].displayName} is also here`
          : `${others.length} other people are here`
      }
    >
      <div className="flex -space-x-1.5">
        {shown.map((member) => (
          <Tooltip key={member.id}>
            <TooltipTrigger asChild>
              <span className="inline-flex">
                <MemberAvatar member={member} />
              </span>
            </TooltipTrigger>
            <TooltipContent>
              {member.displayName} · {whereText(member)}
            </TooltipContent>
          </Tooltip>
        ))}
      </div>
      {others.length > shown.length ? (
        <Tooltip>
          <TooltipTrigger asChild>
            <span className="ml-1 text-xs font-medium text-muted-foreground tabular-nums">
              +{others.length - shown.length}
            </span>
          </TooltipTrigger>
          <TooltipContent>
            {others
              .slice(shown.length)
              .map((member) => member.displayName)
              .join(", ")}
          </TooltipContent>
        </Tooltip>
      ) : null}
    </div>
  );
}

/** The same roster, narrowed to one ticket, so two people do not silently plan the same thing. */
export function TicketPresence({
  members,
  ticketId,
  selfId,
}: {
  members: PresentMember[];
  ticketId: number;
  selfId?: string | null;
}) {
  const here = members.filter(
    (member) => member.ticketId === ticketId && member.id !== selfId,
  );
  if (!here.length) return null;
  return (
    <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
      <span className="flex -space-x-1">
        {here.slice(0, 3).map((member) => (
          <MemberAvatar key={member.id} member={member} size="sm" />
        ))}
      </span>
      {here.length === 1
        ? `${here[0].displayName} is here too`
        : `${here.length} others are here`}
    </span>
  );
}
