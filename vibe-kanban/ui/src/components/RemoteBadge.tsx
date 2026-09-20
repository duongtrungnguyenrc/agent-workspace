import { GlobeIcon, WifiIcon } from "lucide-react";
import type { WorkspaceIdentity } from "../types/workspace";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";

/**
 * That this browser is somewhere other than the machine running the workspace.
 *
 * Deliberately separate from who else is here: one person on a phone across the room is a remote session and not
 * co-work, and two people at the same desk are co-work and not a remote session. Conflating them would mean the
 * interface could not tell you which of the two you are looking at.
 */
export function RemoteBadge({
  identity,
}: {
  identity: WorkspaceIdentity | null;
}) {
  const connection = identity?.connection;
  if (!connection?.remote) return null;

  const onLan = connection.via === "lan";
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span
          className="inline-flex shrink-0 items-center gap-1 rounded-full border border-sky-500/40 bg-sky-500/10 px-2 py-0.5 text-[11px] font-semibold text-sky-700 dark:text-sky-300"
          aria-label={
            onLan
              ? "Connected over the local network"
              : "Connected over the workspace's public address"
          }
        >
          {onLan ? (
            <WifiIcon className="size-3" />
          ) : (
            <GlobeIcon className="size-3" />
          )}
          <span className="max-sm:hidden">Remote</span>
        </span>
      </TooltipTrigger>
      <TooltipContent>
        {onLan
          ? "You are on the local network, not the machine running this workspace."
          : "You reached this workspace through its public address."}
        {connection.host ? ` (${connection.host})` : ""}
      </TooltipContent>
    </Tooltip>
  );
}
