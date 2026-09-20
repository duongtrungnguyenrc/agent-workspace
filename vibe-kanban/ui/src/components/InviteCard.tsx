import { useState } from "react";
import { CheckIcon, CopyIcon, LinkIcon } from "lucide-react";
import { mutedTextClass } from "../lib/styles";
import type { WorkspaceInvite } from "../types/workspace";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { QrCode } from "./QrCode";

/**
 * A link that has just been made, shown the one time it can be. The QR carries the invite rather than only the
 * address, so pointing a phone at it lands on "what should we call you?" and nothing else — and when the invite was
 * made from a ticket, on that ticket.
 */
export function InviteCard({
  invite,
  publicUrl,
  subject,
}: {
  invite: WorkspaceInvite & { token: string };
  /** The workspace's public address, when it has one: a QR of 127.0.0.1 is no use to a phone. */
  publicUrl?: string | null;
  /** What this invite is about, for the heading — a ticket code, or nothing. */
  subject?: string;
}) {
  const [copied, setCopied] = useState(false);
  const base = publicUrl || window.location.origin;
  const url = `${base}/join?t=${encodeURIComponent(invite.token)}`;
  const reachable =
    Boolean(publicUrl) || !/^https?:\/\/(127\.|localhost|\[::1\])/.test(base);

  return (
    <Card className="gap-2 border-primary/40 bg-primary/5 px-4 py-3">
      <strong className="flex items-center gap-2 text-sm font-semibold">
        <LinkIcon className="size-4 shrink-0 text-primary" />
        <span className="min-w-0 truncate">
          Invite link{" "}
          {subject
            ? `to ${subject}`
            : `for ${invite.label || `a ${invite.role}`}`}
        </span>
      </strong>
      <p className={mutedTextClass}>
        Copy it now. It is stored only as a hash, so this is the one time it can
        be read. Anyone who opens it joins as a {invite.role}
        {subject ? ` and lands on ${subject}` : ""}.
      </p>
      <div className="flex flex-col items-center gap-3 sm:flex-row sm:items-start">
        <div className="shrink-0 rounded-xl border bg-white p-2">
          <QrCode
            value={url}
            size={132}
            title={`Invite${subject ? ` to ${subject}` : ""}`}
          />
        </div>
        <div className="grid min-w-0 flex-1 gap-2">
          <span className="text-xs font-semibold">
            {reachable
              ? "Point a phone at this to join."
              : "This address only works on this machine."}
          </span>
          {reachable ? null : (
            <span className="text-xs text-muted-foreground">
              Turn on Share this workspace under Network &amp; access, and the
              QR will carry an address a phone can reach.
            </span>
          )}
        </div>
      </div>
      <div className="flex items-center gap-2">
        <Input
          readOnly
          value={url}
          className="font-mono text-xs"
          onFocus={(event) => event.currentTarget.select()}
        />
        <Button
          size="sm"
          variant={copied ? "outline" : "default"}
          onClick={async () => {
            try {
              await navigator.clipboard.writeText(url);
              setCopied(true);
              window.setTimeout(() => setCopied(false), 2000);
            } catch {
              /* A browser that refuses the clipboard still shows the link above. */
            }
          }}
        >
          {copied ? <CheckIcon /> : <CopyIcon />} {copied ? "Copied" : "Copy"}
        </Button>
      </div>
    </Card>
  );
}
