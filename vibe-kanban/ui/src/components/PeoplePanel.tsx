import { useCallback, useEffect, useState } from "react";
import {
  CheckIcon,
  CopyIcon,
  LinkIcon,
  ShieldIcon,
  Trash2Icon,
  UserPlusIcon,
} from "lucide-react";
import { api } from "../lib/api";
import { formatDate } from "../lib/format";
import { mutedTextClass } from "../lib/styles";
import type {
  MemberRole,
  WorkspaceInvite,
  WorkspaceMember,
} from "../types/workspace";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Badge } from "./Badge";
import { QrCode } from "./QrCode";

const ROLE_TONE: Record<MemberRole, string> = {
  owner: "violet",
  editor: "emerald",
  viewer: "neutral",
};

const ROLE_SUMMARY: Record<MemberRole, string> = {
  owner: "Everything, including settings, providers, and credentials.",
  editor:
    "Can comment, approve, and steer agents. Cannot reach settings or credentials.",
  viewer:
    "Can read everything and watch an agent work. Cannot change anything.",
};

export function MemberChip({
  member,
  className,
}: {
  member: Pick<WorkspaceMember, "displayName" | "color" | "role">;
  className?: string;
}) {
  return (
    <span className={`inline-flex items-center gap-1.5 ${className || ""}`}>
      <span
        aria-hidden
        className="inline-block size-2 shrink-0 rounded-full"
        style={{
          backgroundColor: `var(--color-${member.color}-500, currentColor)`,
        }}
      />
      <span className="truncate">{member.displayName}</span>
    </span>
  );
}

/**
 * The link is shown once, so copying it — or pointing a phone at it — is the only thing this card is for. The QR
 * carries the invite, not just the address, so scanning it lands on "what should we call you?" and nothing else.
 */
function FreshInvite({
  invite,
  publicUrl,
}: {
  invite: WorkspaceInvite & { token: string };
  /** The workspace's public address, when it has one: a QR of 127.0.0.1 is no use to a phone. */
  publicUrl?: string | null;
}) {
  const [copied, setCopied] = useState(false);
  const base = publicUrl || window.location.origin;
  const url = `${base}/join?t=${encodeURIComponent(invite.token)}`;
  const reachable =
    Boolean(publicUrl) || !/^https?:\/\/(127\.|localhost|\[::1\])/.test(base);
  return (
    <Card className="gap-2 border-primary/40 bg-primary/5 px-4 py-3">
      <strong className="flex items-center gap-2 text-sm font-semibold">
        <LinkIcon className="size-4 text-primary" /> Invite link for{" "}
        {invite.label || `a ${invite.role}`}
      </strong>
      <p className={mutedTextClass}>
        Copy it now. It is stored only as a hash, so this is the one time it can
        be read. Anyone who opens it joins as a {invite.role}.
      </p>
      <div className="flex flex-col items-center gap-3 sm:flex-row sm:items-start">
        <div className="shrink-0 rounded-xl border bg-white p-2">
          <QrCode
            value={url}
            size={132}
            title={`Invite for ${invite.label || invite.role}`}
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

/**
 * Who is in this workspace and who may join it. Owner-only: the server refuses the invite routes to anyone else,
 * and this panel is not rendered for them either.
 */
export function PeoplePanel({
  onError,
}: {
  onError: (message: string | null) => void;
}) {
  const [members, setMembers] = useState<WorkspaceMember[] | null>(null);
  const [invites, setInvites] = useState<WorkspaceInvite[] | null>(null);
  const [fresh, setFresh] = useState<
    (WorkspaceInvite & { token: string }) | null
  >(null);
  const [role, setRole] = useState<"editor" | "viewer">("viewer");
  // Asked for here rather than passed in: an invite QR is only useful if it carries an address a phone can reach,
  // and this panel must not depend on the sharing panel having been opened first.
  const [publicUrl, setPublicUrl] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const [people, links] = await Promise.all([api.members(), api.invites()]);
      setMembers(people);
      setInvites(links);
      onError(null);
      const shared = await api.tunnel().catch(() => null);
      setPublicUrl(shared?.status === "live" ? shared.url : null);
    } catch (err) {
      onError(err instanceof Error ? err.message : "Failed to load people");
    }
  }, [onError]);

  useEffect(() => {
    load();
  }, [load]);

  const active = (members || []).filter((member) => !member.revokedAt);
  const openInvites = (invites || []).filter((invite) => invite.active);

  return (
    <Card className="gap-5 p-5">
      <div>
        <h2 className="flex items-center gap-2 font-semibold">
          <ShieldIcon className="size-4 text-primary" /> People
        </h2>
        <p className={`mt-1 ${mutedTextClass}`}>
          Invite someone and they join by opening a link and typing a name — no
          account, no second password. Everything they do afterwards carries
          that name, and revoking them ends every session they hold.
        </p>
      </div>

      <form
        className="grid gap-3 rounded-xl border p-4"
        onSubmit={async (event) => {
          event.preventDefault();
          const form = event.currentTarget;
          const data = Object.fromEntries(
            new FormData(form).entries(),
          ) as Record<string, string>;
          setBusy(true);
          try {
            const invite = await api.createInvite({
              role,
              label: data.label.trim() || undefined,
              expires: data.expires.trim() || undefined,
              max_uses: data.max_uses ? Number(data.max_uses) : undefined,
            });
            form.reset();
            setFresh(invite as WorkspaceInvite & { token: string });
            onError(null);
            await load();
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
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="grid content-start gap-1.5">
            <Label className="text-xs text-muted-foreground">
              Who is it for
            </Label>
            <Input name="label" placeholder="Minh, or design review" />
          </div>
          <div className="grid content-start gap-1.5">
            <Label className="text-xs text-muted-foreground">Role</Label>
            <Select
              value={role}
              onValueChange={(value) => setRole(value as "editor" | "viewer")}
            >
              <SelectTrigger>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="viewer">Viewer</SelectItem>
                <SelectItem value="editor">Editor</SelectItem>
              </SelectContent>
            </Select>
          </div>
        </div>
        <p className="m-0 text-xs text-muted-foreground">
          {ROLE_SUMMARY[role]}
        </p>
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="grid content-start gap-1.5">
            <Label className="text-xs text-muted-foreground">
              Expires (optional)
            </Label>
            <Input name="expires" placeholder="7d" className="font-mono" />
          </div>
          <div className="grid content-start gap-1.5">
            <Label className="text-xs text-muted-foreground">
              Seats (optional)
            </Label>
            <Input
              name="max_uses"
              type="number"
              min={1}
              max={1000}
              placeholder="unlimited"
            />
          </div>
        </div>
        <div className="flex justify-end">
          <Button type="submit" size="sm" disabled={busy}>
            <UserPlusIcon /> {busy ? "Creating…" : "Create invite link"}
          </Button>
        </div>
      </form>

      {fresh ? <FreshInvite invite={fresh} publicUrl={publicUrl} /> : null}

      <section className="grid grid-cols-[minmax(0,1fr)] gap-2">
        <h3 className="m-0 text-xs font-semibold tracking-wide text-muted-foreground uppercase">
          In this workspace · {active.length}
        </h3>
        {active.map((member) => (
          <div
            className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 rounded-lg border px-3 py-2"
            key={member.id}
          >
            <div className="min-w-0">
              <MemberChip member={member} className="text-sm font-semibold" />
              <span className="block text-xs text-muted-foreground">
                {member.role === "owner"
                  ? "runs this workspace"
                  : `joined ${formatDate(member.createdAt)}`}
                {" · "}last seen {formatDate(member.lastSeenAt)}
              </span>
            </div>
            <div className="flex shrink-0 items-center gap-2">
              <Badge tone={ROLE_TONE[member.role]}>{member.role}</Badge>
              {member.role === "owner" ? null : (
                <Button
                  size="icon-sm"
                  variant="ghost"
                  aria-label={`Remove ${member.displayName}`}
                  onClick={async () => {
                    if (
                      !window.confirm(
                        `Remove ${member.displayName}? Every session they hold ends now.`,
                      )
                    )
                      return;
                    try {
                      await api.revokeMember(member.id);
                      onError(null);
                      await load();
                    } catch (err) {
                      onError(
                        err instanceof Error
                          ? err.message
                          : "Could not remove them",
                      );
                    }
                  }}
                >
                  <Trash2Icon />
                </Button>
              )}
            </div>
          </div>
        ))}
      </section>

      {openInvites.length ? (
        <section className="grid grid-cols-[minmax(0,1fr)] gap-2">
          <h3 className="m-0 text-xs font-semibold tracking-wide text-muted-foreground uppercase">
            Links that still work · {openInvites.length}
          </h3>
          {openInvites.map((invite) => (
            <div
              className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 rounded-lg border px-3 py-2"
              key={invite.id}
            >
              <div className="min-w-0">
                <strong className="block truncate text-sm font-semibold">
                  {invite.label || `Anyone with the link`}
                </strong>
                <span className="block text-xs text-muted-foreground">
                  {invite.role} · used {invite.uses}
                  {invite.maxUses ? ` of ${invite.maxUses}` : " time(s)"}
                  {invite.expiresAt
                    ? ` · expires ${formatDate(invite.expiresAt)}`
                    : " · no expiry"}
                </span>
              </div>
              <Button
                size="sm"
                variant="outline"
                onClick={async () => {
                  try {
                    await api.revokeInvite(invite.id);
                    onError(null);
                    await load();
                  } catch (err) {
                    onError(
                      err instanceof Error
                        ? err.message
                        : "Could not revoke the link",
                    );
                  }
                }}
              >
                Revoke
              </Button>
            </div>
          ))}
        </section>
      ) : null}
    </Card>
  );
}
