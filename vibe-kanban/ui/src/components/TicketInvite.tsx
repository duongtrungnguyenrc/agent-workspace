import { useCallback, useEffect, useState } from "react";
import { UserPlusIcon } from "lucide-react";
import { api } from "../lib/api";
import { mutedTextClass } from "../lib/styles";
import type { WorkspaceInvite } from "../types/workspace";
import { Button } from "@/components/ui/button";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { InviteCard } from "./InviteCard";

/**
 * Bringing someone into a ticket, from the ticket. The link they get lands them on this ticket rather than the
 * board, and the ticket is waiting in their inbox when they arrive, so "have a look at this" is one link and not a
 * conversation about where to find it.
 *
 * Owner-only, like every other way of minting access: the server refuses the route to anyone else, and this button
 * is not rendered for them either.
 */
export function TicketInvite({
  ticketId,
  ticketCode,
  isOwner,
  onError,
}: {
  ticketId: number;
  ticketCode: string;
  isOwner: boolean;
  onError: (message: string | null) => void;
}) {
  const [open, setOpen] = useState(false);
  const [role, setRole] = useState<"editor" | "viewer">("editor");
  // Bringing someone into one piece of work should not hand them the rest of the board by default.
  const [scope, setScope] = useState<"ticket" | "workspace">("ticket");
  const [busy, setBusy] = useState(false);
  const [invite, setInvite] = useState<
    (WorkspaceInvite & { token: string }) | null
  >(null);
  const [publicUrl, setPublicUrl] = useState<string | null>(null);

  const load = useCallback(async () => {
    const [shared, network] = await Promise.all([
      api.tunnel().catch(() => null),
      api.discovery().catch(() => null),
    ]);
    // A public address beats a local one, and a local one beats the loopback this tab happens to be on.
    setPublicUrl(
      (shared?.status === "live" ? shared.url : null) ||
        (network?.lanEnabled ? network.lanUrl : null),
    );
  }, []);

  useEffect(() => {
    if (open) load();
  }, [open, load]);

  if (!isOwner) return null;

  return (
    <>
      <Button
        variant="outline"
        size="sm"
        onClick={() => {
          setInvite(null);
          setOpen(true);
        }}
      >
        <UserPlusIcon /> Invite
      </Button>
      <Sheet open={open} onOpenChange={setOpen}>
        <SheetContent
          side="right"
          className="w-full gap-0 overflow-y-auto sm:max-w-lg"
        >
          <SheetHeader>
            <SheetTitle>Invite someone to {ticketCode}</SheetTitle>
            <SheetDescription>
              They open the link, type a name, and land on this ticket with it
              waiting in their inbox. No account, no second password.
            </SheetDescription>
          </SheetHeader>
          <div className="grid grid-cols-[minmax(0,1fr)] gap-4 px-4 pb-6">
            {invite ? (
              <InviteCard
                invite={invite}
                publicUrl={publicUrl}
                subject={ticketCode}
              />
            ) : (
              <div className="grid gap-3 rounded-xl border p-4">
                <div className="grid gap-1.5">
                  <Label className="text-xs text-muted-foreground">
                    What they can do
                  </Label>
                  <Select
                    value={role}
                    onValueChange={(value) =>
                      setRole(value as "editor" | "viewer")
                    }
                  >
                    <SelectTrigger>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="editor">
                        Editor · can answer and steer the agent
                      </SelectItem>
                      <SelectItem value="viewer">
                        Viewer · can read and watch
                      </SelectItem>
                    </SelectContent>
                  </Select>
                </div>
                <div className="grid gap-1.5">
                  <Label className="text-xs text-muted-foreground">
                    What they can see
                  </Label>
                  <Select
                    value={scope}
                    onValueChange={(value) =>
                      setScope(value as "ticket" | "workspace")
                    }
                  >
                    <SelectTrigger>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="ticket">
                        {ticketCode} and everything under it
                      </SelectItem>
                      <SelectItem value="workspace">
                        The whole workspace
                      </SelectItem>
                    </SelectContent>
                  </Select>
                </div>
                <p className={mutedTextClass}>
                  {scope === "ticket"
                    ? `They see ${ticketCode} and the work beneath it, and nothing else on the board — not even that the rest exists.`
                    : "They see every ticket in this workspace."}{" "}
                  Manage everyone under Settings → People.
                </p>
                <div className="flex justify-end">
                  <Button
                    size="sm"
                    disabled={busy}
                    onClick={async () => {
                      setBusy(true);
                      try {
                        const created = await api.createInvite({
                          role,
                          scope,
                          label: ticketCode,
                          ticket_id: ticketId,
                        });
                        setInvite(
                          created as WorkspaceInvite & { token: string },
                        );
                        onError(null);
                      } catch (err) {
                        onError(
                          err instanceof Error
                            ? err.message
                            : "Could not create the invite",
                        );
                      } finally {
                        setBusy(false);
                      }
                    }}
                  >
                    <UserPlusIcon /> {busy ? "Creating…" : "Create invite link"}
                  </Button>
                </div>
              </div>
            )}
          </div>
        </SheetContent>
      </Sheet>
    </>
  );
}
