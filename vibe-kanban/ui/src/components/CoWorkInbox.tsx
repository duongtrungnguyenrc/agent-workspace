import { useCallback, useEffect, useState } from "react";
import { ExternalLinkIcon, HandshakeIcon, XIcon } from "lucide-react";
import { api } from "../lib/api";
import { formatDate } from "../lib/format";
import { acquireSocket } from "../lib/socket";
import type { TicketCowork } from "../types/workspace";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";

/**
 * Invitations from other workspaces to come and work on one of their tickets.
 *
 * The other side pressed a button; nothing here was pasted. What arrived is a code naming that workspace and one
 * ticket of it — never an address, so this still works after their machine has moved — and the address is looked
 * up on this network at the moment somebody accepts, which is the only moment it is true.
 */
export function CoWorkInbox({ enabled }: { enabled: boolean }) {
  const [invitations, setInvitations] = useState<TicketCowork[]>([]);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!enabled) return;
    try {
      const all = await api.coworkInvitations();
      setInvitations(all.filter((item) => item.status !== "declined"));
    } catch {
      /* Not being able to ask and having none waiting come to the same thing here. */
    }
  }, [enabled]);

  useEffect(() => {
    load();
  }, [load]);

  useEffect(() => {
    if (!enabled) return;
    const handle = acquireSocket();
    // An invitation can land at any moment: the other workspace does not know or care what this one is doing.
    const onInvited = () => load();
    handle.socket.on("cowork:invited", onInvited);
    return () => {
      handle.socket.off("cowork:invited", onInvited);
      handle.release();
    };
  }, [enabled, load]);

  const accept = async (entry: TicketCowork) => {
    setBusy(entry.id);
    setProblem(null);
    try {
      // Asked for now, not when it arrived: where that workspace is answering may have changed since.
      const { joinUrl } = await api.resolveCoworkCode(entry.inviteUrl);
      await api.setCoworkStatus(entry.id, "accepted").catch(() => undefined);
      window.open(joinUrl, "_blank", "noopener");
      await load();
    } catch (err) {
      setProblem(
        err instanceof Error ? err.message : "Could not reach that workspace",
      );
    } finally {
      setBusy(null);
    }
  };

  if (!enabled || !invitations.length) return null;
  const waiting = invitations.filter((item) => item.status === "invited");

  return (
    <DropdownMenu open={open} onOpenChange={setOpen}>
      <DropdownMenuTrigger asChild>
        <Button
          variant="ghost"
          size="icon"
          className="relative"
          aria-label={
            waiting.length
              ? `${waiting.length} co-work invitation${waiting.length === 1 ? "" : "s"}`
              : "Co-work invitations"
          }
        >
          <HandshakeIcon />
          {waiting.length ? (
            <span className="absolute top-1 right-1 grid size-4 place-items-center rounded-full bg-primary text-[9px] font-semibold text-primary-foreground tabular-nums">
              {waiting.length > 9 ? "9+" : waiting.length}
            </span>
          ) : null}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-80 p-0">
        <div className="border-b px-3 py-2 text-xs font-semibold">
          Asked to co-work · {invitations.length}
        </div>
        {problem ? (
          <p className="m-0 border-b bg-destructive/10 px-3 py-2 text-[11px] text-destructive">
            {problem}
          </p>
        ) : null}
        <ul className="m-0 max-h-80 list-none overflow-y-auto p-0">
          {invitations.map((entry) => (
            <li className="border-b px-3 py-2 last:border-b-0" key={entry.id}>
              <span className="block text-xs font-semibold">
                {entry.peerName} asked you onto{" "}
                {entry.title || `#${entry.remoteTicketId ?? ""}`}
              </span>
              {entry.part ? (
                <span className="mt-0.5 block text-xs text-muted-foreground">
                  to look at {entry.part}
                </span>
              ) : null}
              <span className="mt-0.5 block text-[11px] text-muted-foreground">
                {entry.inviteUrl.split("#")[0]} · {formatDate(entry.createdAt)}
              </span>
              <div className="mt-1.5 flex items-center gap-1.5">
                <Button
                  size="sm"
                  disabled={busy === entry.id}
                  onClick={() => accept(entry)}
                >
                  <ExternalLinkIcon />
                  {busy === entry.id ? "Finding them…" : "Open their ticket"}
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={async () => {
                    await api
                      .setCoworkStatus(entry.id, "declined")
                      .catch(() => undefined);
                    setInvitations((current) =>
                      current.filter((item) => item.id !== entry.id),
                    );
                  }}
                >
                  <XIcon /> No
                </Button>
              </div>
            </li>
          ))}
        </ul>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
