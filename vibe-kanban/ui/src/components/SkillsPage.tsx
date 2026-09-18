import { useCallback, useEffect, useMemo, useState } from "react";
import {
  AlertTriangleIcon,
  ArrowLeftIcon,
  BlocksIcon,
  FileTextIcon,
  PlusIcon,
  SearchIcon,
  StoreIcon,
  WorkflowIcon,
} from "lucide-react";
import { api } from "../lib/api";
import { formatDate } from "../lib/format";
import { mutedTextClass } from "../lib/styles";
import type {
  SkillAgent,
  SkillCollection,
  SkillProvenance,
  SkillSummary,
} from "../types/workspace";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { Badge } from "./Badge";
import { SkillMarketplace } from "./SkillMarketplace";

export const AGENT_LABELS: Record<SkillAgent, string> = {
  claude: "Claude Code",
  codex: "Codex",
};
export const roleTone = (role: SkillSummary["role"]) =>
  role === "core" ? "indigo" : "teal";

interface SkillsPageProps {
  refreshKey: number;
  onBack: () => void;
  onOpen: (name: string) => void;
  onError: (message: string | null) => void;
}

/** Per-agent link toggles. A link is a symlink from .claude/skills or .codex/skills into .agents/skills. */
export function SkillLinks({
  skill,
  targets,
  onChange,
  compact,
}: {
  skill: Pick<SkillSummary, "name" | "links">;
  targets: Record<SkillAgent, boolean>;
  onChange: (agent: SkillAgent, linked: boolean) => Promise<void>;
  compact?: boolean;
}) {
  const [busy, setBusy] = useState<SkillAgent | null>(null);
  return (
    <div
      className={compact ? "flex flex-wrap items-center gap-3" : "grid gap-2"}
      onClick={(event) => event.stopPropagation()}
    >
      {(Object.keys(AGENT_LABELS) as SkillAgent[]).map((agent) => {
        const available = targets[agent];
        const control = (
          <label
            className="flex cursor-pointer items-center gap-2 text-xs text-muted-foreground"
            key={agent}
          >
            <Switch
              checked={skill.links[agent]}
              disabled={!available || busy === agent}
              aria-label={`${AGENT_LABELS[agent]} link`}
              onCheckedChange={async (checked) => {
                setBusy(agent);
                try {
                  await onChange(agent, checked);
                } finally {
                  setBusy(null);
                }
              }}
            />
            {AGENT_LABELS[agent]}
          </label>
        );
        if (available) return control;
        return (
          <Tooltip key={agent}>
            <TooltipTrigger asChild>
              <span className="inline-flex">{control}</span>
            </TooltipTrigger>
            <TooltipContent>
              The .{agent} folder does not exist yet. Run scripts/setup.sh to
              create it.
            </TooltipContent>
          </Tooltip>
        );
      })}
    </div>
  );
}

function SkillCard({
  skill,
  targets,
  provenance,
  onOpen,
  onLink,
}: {
  skill: SkillSummary;
  targets: Record<SkillAgent, boolean>;
  /** Set when the skill was installed from a marketplace rather than written here. */
  provenance?: SkillProvenance;
  onOpen: () => void;
  onLink: (agent: SkillAgent, linked: boolean) => Promise<void>;
}) {
  return (
    <Card
      className="cursor-pointer gap-3 px-4 py-4 transition-colors hover:bg-accent/40"
      role="button"
      tabIndex={0}
      onClick={onOpen}
      onKeyDown={(event) => {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          onOpen();
        }
      }}
    >
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <span className="block font-mono text-[11px] font-semibold tracking-wide text-primary">
            {skill.name}
          </span>
          <strong className="block truncate text-sm font-semibold">
            {skill.title}
          </strong>
        </div>
        <div className="flex shrink-0 flex-wrap justify-end gap-1">
          {provenance ? (
            <Tooltip>
              <TooltipTrigger asChild>
                <span className="inline-flex">
                  <Badge tone="sky">
                    <StoreIcon className="mr-1 inline size-3" />
                    {provenance.marketplace}
                  </Badge>
                </span>
              </TooltipTrigger>
              <TooltipContent>
                {provenance.entry} at {provenance.commit.slice(0, 8)}. Update it
                from the marketplace panel.
              </TooltipContent>
            </Tooltip>
          ) : null}
          <Badge tone={roleTone(skill.role)}>
            {skill.role === "core" ? "Flow" : "Standalone"}
          </Badge>
        </div>
      </div>
      <p className="m-0 line-clamp-3 text-sm leading-6 text-foreground/80">
        {skill.description || (
          <span className="text-muted-foreground">No description.</span>
        )}
      </p>
      {skill.workflow ? (
        <span className="flex w-fit items-center gap-1 text-xs text-muted-foreground">
          <WorkflowIcon className="size-3.5" /> runs the{" "}
          <code className="font-mono text-[11px] text-foreground/80">
            {skill.workflow}
          </code>{" "}
          workflow
        </span>
      ) : null}
      {skill.warnings.length ? (
        <p className="m-0 flex items-start gap-1.5 text-xs text-amber-600 dark:text-amber-400">
          <AlertTriangleIcon className="mt-0.5 size-3.5 shrink-0" />
          <span>{skill.warnings[0]}</span>
        </p>
      ) : null}
      <div className="flex flex-wrap items-center justify-between gap-3 border-t pt-3">
        <SkillLinks skill={skill} targets={targets} onChange={onLink} compact />
        <span className="flex items-center gap-1 text-xs text-muted-foreground tabular-nums">
          <FileTextIcon className="size-3.5" /> {skill.files.length} ·{" "}
          {formatDate(skill.updated_at)}
        </span>
      </div>
    </Card>
  );
}

export function SkillsPage({
  refreshKey,
  onBack,
  onOpen,
  onError,
}: SkillsPageProps) {
  const [collection, setCollection] = useState<SkillCollection | null>(null);
  const [query, setQuery] = useState("");
  const [composerOpen, setComposerOpen] = useState(false);
  const [marketOpen, setMarketOpen] = useState(false);
  const [creating, setCreating] = useState(false);
  const [provenance, setProvenance] = useState<Record<string, SkillProvenance>>(
    {},
  );

  const load = useCallback(async () => {
    try {
      setCollection(await api.skills());
      onError(null);
    } catch (err) {
      onError(err instanceof Error ? err.message : "Failed to load skills");
    }
    // Where each skill came from is a decoration: a workspace with no marketplace still lists its skills.
    try {
      const market = await api.marketplace();
      setProvenance(
        Object.fromEntries(
          market.installed.map((item) => [item.name, item.source]),
        ),
      );
    } catch {
      setProvenance({});
    }
  }, [onError]);

  useEffect(() => {
    load();
  }, [load, refreshKey]);

  const link = useCallback(
    async (name: string, agent: SkillAgent, linked: boolean) => {
      try {
        const updated = await api.linkSkill(name, { [agent]: linked });
        setCollection((current) =>
          current
            ? {
                ...current,
                skills: current.skills.map((skill) =>
                  skill.name === name
                    ? { ...skill, links: updated.links }
                    : skill,
                ),
              }
            : current,
        );
        onError(null);
      } catch (err) {
        onError(err instanceof Error ? err.message : "Link failed");
      }
    },
    [onError],
  );

  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase();
    const skills = collection?.skills || [];
    if (!needle) return skills;
    return skills.filter((skill) =>
      [skill.name, skill.title, skill.description, skill.role]
        .join(" ")
        .toLowerCase()
        .includes(needle),
    );
  }, [collection, query]);

  const core = filtered.filter((skill) => skill.role === "core");
  const plugins = filtered.filter((skill) => skill.role === "plugin");
  const targets = collection?.targets || { claude: false, codex: false };

  return (
    <section className="grid gap-4">
      <header className="flex flex-col gap-3 md:flex-row md:items-end md:justify-between">
        <div className="min-w-0">
          <Button variant="ghost" size="sm" className="-ml-2" onClick={onBack}>
            <ArrowLeftIcon /> Board
          </Button>
          <h1 className="mt-2 mb-1 flex items-center gap-2 text-2xl font-semibold tracking-tight">
            <BlocksIcon className="size-5 text-primary" /> Skills
          </h1>
          <p className="m-0 max-w-2xl text-sm text-muted-foreground">
            A skill is how an agent discovers what this workspace can do: its
            frontmatter name and description are the whole contract, and links
            make it visible to each agent. Most skills are a few lines that name
            the workflow they run, because what the agent does, and in what
            order, lives in the workflow. The rest are connectors to systems the
            workspace does not talk to itself, such as GitHub, Jira, Teams, or
            Slack.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <div className="relative">
            <SearchIcon className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" />
            <Input
              value={query}
              placeholder="Filter skills"
              className="h-8 w-56 pl-8"
              onChange={(event) => setQuery(event.target.value)}
            />
          </div>
          <Button
            size="sm"
            variant="outline"
            onClick={() => setMarketOpen(true)}
          >
            <StoreIcon /> Marketplace
          </Button>
          <Button size="sm" onClick={() => setComposerOpen(true)}>
            <PlusIcon /> New skill
          </Button>
        </div>
      </header>

      <Card className="gap-1 px-4 py-3 text-sm">
        <strong className="text-sm font-semibold">
          How agents pick up changes
        </strong>
        <p className={mutedTextClass}>
          Edited skill content is read the next time an agent uses the skill.
          New or removed skills are discovered when an agent session starts, so
          reload the agent after adding or removing one. Only edits made here
          interrupt work in flight: a running task is warned on its next CLI
          command and told to run{" "}
          <code className="font-mono text-xs">
            pnpm vk reload &lt;task-id&gt;
          </code>
          . Editing the same files in your editor or pulling them from git
          changes nothing for a task that is already running.
        </p>
      </Card>

      {!collection ? (
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
          {[0, 1, 2].map((index) => (
            <Skeleton className="h-40 w-full" key={index} />
          ))}
        </div>
      ) : filtered.length === 0 ? (
        <Card className="px-4 py-8 text-center">
          <p className={mutedTextClass}>
            {collection.skills.length
              ? "No skills match the filter."
              : "No skills installed yet."}
          </p>
        </Card>
      ) : (
        <>
          {core.length ? (
            <section className="grid gap-3">
              <h2 className="m-0 text-xs font-semibold tracking-wide text-muted-foreground uppercase">
                Part of the flow · {core.length}
              </h2>
              <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
                {core.map((skill) => (
                  <SkillCard
                    key={skill.name}
                    skill={skill}
                    targets={targets}
                    provenance={provenance[skill.name]}
                    onOpen={() => onOpen(skill.name)}
                    onLink={(agent, linked) => link(skill.name, agent, linked)}
                  />
                ))}
              </div>
            </section>
          ) : null}
          {plugins.length ? (
            <section className="grid gap-3">
              <h2 className="m-0 text-xs font-semibold tracking-wide text-muted-foreground uppercase">
                Standalone · {plugins.length}
              </h2>
              <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
                {plugins.map((skill) => (
                  <SkillCard
                    key={skill.name}
                    skill={skill}
                    targets={targets}
                    provenance={provenance[skill.name]}
                    onOpen={() => onOpen(skill.name)}
                    onLink={(agent, linked) => link(skill.name, agent, linked)}
                  />
                ))}
              </div>
            </section>
          ) : null}
        </>
      )}

      <SkillMarketplace
        open={marketOpen}
        onOpenChange={setMarketOpen}
        onInstalled={() => load()}
        onError={onError}
      />

      <Sheet open={composerOpen} onOpenChange={setComposerOpen}>
        <SheetContent
          side="right"
          className="w-full gap-0 overflow-y-auto sm:max-w-lg"
        >
          <SheetHeader>
            <SheetTitle>New skill</SheetTitle>
            <SheetDescription>
              {collection?.template
                ? "Starts from .agents/templates/plugin-skill and is linked into every agent folder that exists."
                : "Creates a minimal SKILL.md and links it into every agent folder that exists."}
            </SheetDescription>
          </SheetHeader>
          <form
            className="grid gap-4 px-4 pb-4"
            onSubmit={async (event) => {
              event.preventDefault();
              const form = event.currentTarget;
              const data = Object.fromEntries(
                new FormData(form).entries(),
              ) as Record<string, string>;
              setCreating(true);
              try {
                const skill = await api.createSkill({
                  name: data.name.trim(),
                  description: data.description.trim(),
                  title: data.title.trim() || undefined,
                });
                form.reset();
                setComposerOpen(false);
                onError(null);
                onOpen(skill.name);
              } catch (err) {
                onError(err instanceof Error ? err.message : "Create failed");
              } finally {
                setCreating(false);
              }
            }}
          >
            <div className="grid gap-1.5">
              <Label className="text-xs text-muted-foreground">Name</Label>
              <Input
                name="name"
                required
                autoFocus
                pattern="[a-z0-9][a-z0-9-]*"
                placeholder="teams-notify"
                className="font-mono"
              />
              <span className="text-xs text-muted-foreground">
                Lowercase letters, digits, and dashes. Becomes the directory and
                the frontmatter name.
              </span>
            </div>
            <div className="grid gap-1.5">
              <Label className="text-xs text-muted-foreground">
                Description
              </Label>
              <Input
                name="description"
                required
                placeholder="Post blocking questions to a Microsoft Teams channel and read the replies back."
              />
              <span className="text-xs text-muted-foreground">
                One sentence starting with a verb. Agents read it to judge when
                the skill fits a decision.
              </span>
            </div>
            <div className="grid gap-1.5">
              <Label className="text-xs text-muted-foreground">
                Title (optional)
              </Label>
              <Input name="title" placeholder="Teams Notify" />
            </div>
            <SheetFooter className="flex-row justify-end px-0">
              <Button type="submit" disabled={creating}>
                {creating ? "Creating…" : "Create skill"}
              </Button>
              <Button
                type="button"
                variant="outline"
                onClick={() => setComposerOpen(false)}
              >
                Cancel
              </Button>
            </SheetFooter>
          </form>
        </SheetContent>
      </Sheet>
    </section>
  );
}
