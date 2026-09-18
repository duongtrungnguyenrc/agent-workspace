import { useCallback, useEffect, useState } from "react";
import {
  DownloadIcon,
  ExternalLinkIcon,
  RefreshCwIcon,
  StoreIcon,
  Trash2Icon,
} from "lucide-react";
import { api } from "../lib/api";
import { mutedTextClass } from "../lib/styles";
import type {
  MarketplaceCollection,
  MarketplaceEntry,
  MarketplaceListing,
  MarketplaceSource,
} from "../types/workspace";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { Badge } from "./Badge";

function SourceEntry({
  entry,
  busy,
  onInstall,
}: {
  entry: MarketplaceEntry;
  busy: boolean;
  onInstall: (force: boolean) => void;
}) {
  // A name collision with a skill this marketplace did not install is the one case that needs a deliberate answer.
  const conflict = entry.installed && !entry.from;
  return (
    <Card className="gap-2 px-3 py-3">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <span className="block font-mono text-[11px] font-semibold tracking-wide text-primary">
            {entry.name}
          </span>
          <span className="block truncate text-xs text-muted-foreground">
            {entry.entry} · {entry.files} file{entry.files === 1 ? "" : "s"}
          </span>
        </div>
        {entry.from ? <Badge tone="emerald">Installed</Badge> : null}
        {conflict ? <Badge tone="amber">Name taken</Badge> : null}
      </div>
      <p className="m-0 line-clamp-2 text-sm leading-6 text-foreground/80">
        {entry.description || (
          <span className="text-muted-foreground">No description.</span>
        )}
      </p>
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs text-muted-foreground">
          {entry.workflow ? `runs the ${entry.workflow} workflow` : ""}
        </span>
        <Button
          size="sm"
          variant={entry.from ? "outline" : conflict ? "outline" : "default"}
          disabled={busy}
          onClick={() => onInstall(entry.installed)}
        >
          {entry.from ? (
            <>
              <RefreshCwIcon /> Reinstall
            </>
          ) : conflict ? (
            <>
              <DownloadIcon /> Replace local skill
            </>
          ) : (
            <>
              <DownloadIcon /> Install
            </>
          )}
        </Button>
      </div>
    </Card>
  );
}

function SourceCard({
  source,
  listing,
  busy,
  onBrowse,
  onRemove,
  onInstall,
}: {
  source: MarketplaceSource;
  listing: MarketplaceListing | undefined;
  busy: string | null;
  onBrowse: () => void;
  onRemove: () => void;
  onInstall: (entry: MarketplaceEntry, force: boolean) => void;
}) {
  return (
    <Card className="gap-3 px-4 py-3">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <strong className="block truncate text-sm font-semibold">
            {source.name}
          </strong>
          <span className="block truncate font-mono text-[11px] text-muted-foreground">
            {source.url}
            {source.ref ? ` @ ${source.ref}` : ""}
          </span>
          {source.path ? (
            <span className="block truncate font-mono text-[11px] text-muted-foreground">
              in {source.path}/
            </span>
          ) : null}
          {listing ? (
            <span className="block font-mono text-[11px] text-muted-foreground">
              at {listing.commit.slice(0, 8)} · {listing.entries.length} skill
              {listing.entries.length === 1 ? "" : "s"}
            </span>
          ) : null}
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <Button
            size="sm"
            variant="outline"
            disabled={busy === source.id}
            onClick={onBrowse}
          >
            <RefreshCwIcon /> {busy === source.id ? "Fetching…" : "Browse"}
          </Button>
          <Button
            size="icon-sm"
            variant="ghost"
            aria-label={`Remove ${source.name}`}
            onClick={onRemove}
          >
            <Trash2Icon />
          </Button>
        </div>
      </div>
      {listing ? (
        listing.entries.length ? (
          <div className="grid grid-cols-[minmax(0,1fr)] gap-2 border-t pt-3">
            {listing.entries.map((entry) => (
              <SourceEntry
                key={entry.entry}
                entry={entry}
                busy={busy === `${source.id}:${entry.entry}`}
                onInstall={(force) => onInstall(entry, force)}
              />
            ))}
          </div>
        ) : (
          <p className={`${mutedTextClass} border-t pt-3`}>
            No SKILL.md anywhere in this repository.
          </p>
        )
      ) : null}
    </Card>
  );
}

/**
 * Skills other people wrote, taken from git repositories the workspace has been pointed at. Both halves touch the
 * network and the workspace, so browsing and installing are separate, explicit steps rather than a background sync.
 */
export function SkillMarketplace({
  open,
  onOpenChange,
  onInstalled,
  onError,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onInstalled: (name: string) => void;
  onError: (message: string | null) => void;
}) {
  const [collection, setCollection] = useState<MarketplaceCollection | null>(
    null,
  );
  const [listings, setListings] = useState<Record<string, MarketplaceListing>>(
    {},
  );
  const [busy, setBusy] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);

  const load = useCallback(async () => {
    try {
      setCollection(await api.marketplace());
      onError(null);
    } catch (err) {
      onError(err instanceof Error ? err.message : "Failed to load sources");
    }
  }, [onError]);

  useEffect(() => {
    if (open) load();
  }, [open, load]);

  const browse = useCallback(
    async (id: string) => {
      setBusy(id);
      try {
        const [listing] = await api.browseMarketplace(id);
        if (listing) setListings((current) => ({ ...current, [id]: listing }));
        onError(null);
      } catch (err) {
        onError(err instanceof Error ? err.message : "Browse failed");
      } finally {
        setBusy(null);
      }
    },
    [onError],
  );

  const install = useCallback(
    async (
      source: MarketplaceSource,
      entry: MarketplaceEntry,
      force: boolean,
    ) => {
      setBusy(`${source.id}:${entry.entry}`);
      try {
        const result = await api.installMarketplaceSkill({
          id: source.id,
          entry: entry.entry,
          force,
        });
        onError(null);
        onInstalled(result.installed);
        await load();
        await browse(source.id);
      } catch (err) {
        onError(err instanceof Error ? err.message : "Install failed");
      } finally {
        setBusy(null);
      }
    },
    [browse, load, onError, onInstalled],
  );

  const remove = useCallback(
    async (source: MarketplaceSource) => {
      if (
        !window.confirm(
          `Remove ${source.name}? Skills already installed from it stay where they are.`,
        )
      )
        return;
      try {
        await api.removeMarketplace(source.id);
        setListings((current) => {
          const next = { ...current };
          delete next[source.id];
          return next;
        });
        onError(null);
        await load();
      } catch (err) {
        onError(err instanceof Error ? err.message : "Remove failed");
      }
    },
    [load, onError],
  );

  const sources = collection?.sources || [];
  const installed = collection?.installed || [];

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent
        side="right"
        className="w-full gap-0 overflow-y-auto sm:max-w-2xl"
      >
        <SheetHeader>
          <SheetTitle className="flex items-center gap-2">
            <StoreIcon className="size-4 text-primary" /> Skill marketplace
          </SheetTitle>
          <SheetDescription>
            A marketplace is any git repository holding directories with a
            SKILL.md. Installing copies one into .agents/skills and remembers
            where it came from, so it can be updated later.
          </SheetDescription>
        </SheetHeader>

        <div className="grid grid-cols-[minmax(0,1fr)] gap-4 px-4 pb-6">
          <form
            className="grid gap-3 rounded-lg border p-3"
            onSubmit={async (event) => {
              event.preventDefault();
              const form = event.currentTarget;
              const data = Object.fromEntries(
                new FormData(form).entries(),
              ) as Record<string, string>;
              setAdding(true);
              try {
                const source = await api.addMarketplace({
                  url: data.url.trim(),
                  name: data.name.trim() || undefined,
                  ref: data.ref.trim() || undefined,
                  path: data.path.trim() || undefined,
                });
                form.reset();
                onError(null);
                await load();
                await browse(source.id);
              } catch (err) {
                onError(err instanceof Error ? err.message : "Add failed");
              } finally {
                setAdding(false);
              }
            }}
          >
            <div className="grid gap-1.5">
              <Label className="text-xs text-muted-foreground">
                Repository
              </Label>
              <Input
                name="url"
                required
                placeholder="https://github.com/acme/agent-skills.git"
                className="font-mono text-xs"
              />
              <span className="text-xs text-muted-foreground">
                A git URL, an absolute path to a local repository, or the link
                you copied from a folder on GitHub, GitLab, or Bitbucket — the
                branch and folder in it fill the fields below. Cloning runs
                without a credential prompt, so a private repository needs its
                credentials already configured for git.
              </span>
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="grid content-start gap-1.5">
                <Label className="text-xs text-muted-foreground">
                  Name (optional)
                </Label>
                <Input name="name" placeholder="Team skills" />
              </div>
              <div className="grid content-start gap-1.5">
                <Label className="text-xs text-muted-foreground">
                  Branch or tag (optional)
                </Label>
                <Input name="ref" placeholder="main" className="font-mono" />
              </div>
            </div>
            <div className="grid gap-1.5">
              <Label className="text-xs text-muted-foreground">
                Folder (optional)
              </Label>
              <Input
                name="path"
                placeholder="skills/frontend-design"
                className="font-mono text-xs"
              />
              <span className="text-xs text-muted-foreground">
                Where the skills sit inside the repository. Leave it empty to
                search the whole thing; name a folder to add one shelf, or one
                skill, out of a repository that holds hundreds.
              </span>
            </div>
            <div className="flex justify-end">
              <Button type="submit" size="sm" disabled={adding}>
                {adding ? "Adding…" : "Add marketplace"}
              </Button>
            </div>
          </form>

          {!collection ? null : sources.length === 0 ? (
            <Card className="px-4 py-8 text-center">
              <p className={mutedTextClass}>
                No marketplace added yet. Point this at a repository above, or
                run{" "}
                <code className="font-mono text-xs">
                  pnpm vk marketplace add --url &lt;repository&gt;
                </code>
                .
              </p>
            </Card>
          ) : (
            sources.map((source) => (
              <SourceCard
                key={source.id}
                source={source}
                listing={listings[source.id]}
                busy={busy}
                onBrowse={() => browse(source.id)}
                onRemove={() => remove(source)}
                onInstall={(entry, force) => install(source, entry, force)}
              />
            ))
          )}

          {installed.length ? (
            <section className="grid grid-cols-[minmax(0,1fr)] gap-2">
              <h2 className="m-0 text-xs font-semibold tracking-wide text-muted-foreground uppercase">
                Installed from a marketplace · {installed.length}
              </h2>
              {installed.map((item) => (
                <Card
                  className="flex-row items-center justify-between gap-3 px-3 py-2"
                  key={item.name}
                >
                  <div className="min-w-0">
                    <span className="block font-mono text-[11px] font-semibold text-primary">
                      {item.name}
                    </span>
                    <span className="block truncate text-xs text-muted-foreground">
                      {item.source.marketplace} · {item.source.entry} ·{" "}
                      {item.source.commit.slice(0, 8)}
                    </span>
                  </div>
                  <div className="flex shrink-0 items-center gap-1">
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={busy === `update:${item.name}`}
                      onClick={async () => {
                        setBusy(`update:${item.name}`);
                        try {
                          const result = await api.updateMarketplaceSkill(
                            item.name,
                          );
                          onError(null);
                          onInstalled(result.installed);
                          await load();
                        } catch (err) {
                          onError(
                            err instanceof Error
                              ? err.message
                              : "Update failed",
                          );
                        } finally {
                          setBusy(null);
                        }
                      }}
                    >
                      <RefreshCwIcon />{" "}
                      {busy === `update:${item.name}` ? "Updating…" : "Update"}
                    </Button>
                    {/^https?:/.test(item.source.url) ? (
                      <Button size="icon-sm" variant="ghost" asChild>
                        <a
                          href={item.source.url.replace(/\.git$/, "")}
                          target="_blank"
                          rel="noreferrer"
                          aria-label={`Open ${item.source.marketplace}`}
                        >
                          <ExternalLinkIcon />
                        </a>
                      </Button>
                    ) : null}
                  </div>
                </Card>
              ))}
            </section>
          ) : null}
        </div>
      </SheetContent>
    </Sheet>
  );
}
