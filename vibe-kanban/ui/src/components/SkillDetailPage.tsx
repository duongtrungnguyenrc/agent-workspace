import { useCallback, useEffect, useMemo, useState } from "react";
import {
  AlertTriangleIcon,
  ArrowLeftIcon,
  ExternalLinkIcon,
  FilePlusIcon,
  FileTextIcon,
  RotateCwIcon,
  SaveIcon,
  Trash2Icon,
} from "lucide-react";
import { api } from "../lib/api";
import { formatDate } from "../lib/format";
import { Markdown } from "../lib/markdown";
import { mutedTextClass } from "../lib/styles";
import type {
  SkillAgent,
  SkillDetail,
  WorkflowCollection,
} from "../types/workspace";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import { Badge } from "./Badge";
import { AGENT_LABELS, SkillLinks, roleTone } from "./SkillsPage";

interface SkillDetailPageProps {
  name: string;
  refreshKey: number;
  onBack: () => void;
  onOpenWorkflow: (name: string) => void;
  onError: (message: string | null) => void;
}

const NO_WORKFLOW = "__none__";

function isMarkdown(path: string) {
  return /\.(md|markdown)$/i.test(path);
}

function splitFrontmatter(text: string): {
  frontmatter: string[];
  body: string;
} {
  const match = text.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/);
  if (!match) return { frontmatter: [], body: text };
  return {
    frontmatter: match[1].split(/\r?\n/).filter((line) => line.trim()),
    body: text.slice(match[0].length),
  };
}

function MarkdownPreview({ value }: { value: string }) {
  const { frontmatter, body } = splitFrontmatter(value);
  return (
    <div className="grid gap-4">
      {frontmatter.length ? (
        <dl className="m-0 grid gap-1 rounded-lg border bg-muted/40 px-3 py-2 font-mono text-xs">
          {frontmatter.map((line, index) => {
            const [key, ...rest] = line.split(":");
            return (
              <div
                className="grid grid-cols-[120px_minmax(0,1fr)] gap-2 max-sm:grid-cols-1"
                key={`${key}-${index}`}
              >
                <dt className="truncate text-muted-foreground">{key.trim()}</dt>
                <dd className="m-0 break-words text-foreground/85">
                  {rest.join(":").trim()}
                </dd>
              </div>
            );
          })}
        </dl>
      ) : null}
      <Markdown value={body} />
    </div>
  );
}

export function SkillDetailPage({
  name,
  refreshKey,
  onBack,
  onOpenWorkflow,
  onError,
}: SkillDetailPageProps) {
  const [skill, setSkill] = useState<SkillDetail | null>(null);
  const [selected, setSelected] = useState("SKILL.md");
  const [draft, setDraft] = useState("");
  const [tab, setTab] = useState("preview");
  const [saving, setSaving] = useState(false);
  const [stale, setStale] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deleteFileOpen, setDeleteFileOpen] = useState(false);
  const [newFile, setNewFile] = useState("");
  const [workflows, setWorkflows] = useState<WorkflowCollection | null>(null);

  const document = useMemo(
    () => skill?.documents.find((doc) => doc.path === selected) || null,
    [skill, selected],
  );
  const dirty = document !== null && draft !== document.content;

  const load = useCallback(
    async (force = false) => {
      try {
        const next = await api.skill(name);
        setSkill((current) => {
          const currentDoc = current?.documents.find(
            (doc) => doc.path === selected,
          );
          const nextDoc = next.documents.find((doc) => doc.path === selected);
          const editing = currentDoc && draft !== currentDoc.content;
          if (
            current &&
            editing &&
            !force &&
            nextDoc &&
            nextDoc.content !== currentDoc.content
          ) {
            // Keep the unsaved edit; the banner offers to reload.
            setStale(true);
            return { ...next, documents: current.documents };
          }
          setStale(false);
          return next;
        });
        onError(null);
      } catch (err) {
        const message =
          err instanceof Error ? err.message : "Failed to load skill";
        onError(message);
        if (message.includes("not found")) onBack();
      }
    },
    [draft, name, onBack, onError, selected],
  );

  useEffect(() => {
    setSkill(null);
    setSelected("SKILL.md");
    setDraft("");
    setTab("preview");
    setStale(false);
  }, [name]);

  useEffect(() => {
    load();
    api
      .workflows()
      .then(setWorkflows)
      .catch(() => setWorkflows(null));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [name, refreshKey]);

  useEffect(() => {
    // Sync the editor when a document is selected, saved, or reloaded from disk. While the user edits, `load` keeps the
    // old document content in place (and shows the stale banner), so this does not clobber unsaved changes.
    if (document) setDraft(document.content);
  }, [document]);

  const save = useCallback(async () => {
    if (!skill || !document) return;
    setSaving(true);
    try {
      const updated = await api.saveSkillFile(skill.name, document.path, draft);
      setSkill(updated);
      setStale(false);
      onError(null);
    } catch (err) {
      onError(err instanceof Error ? err.message : "Save failed");
    } finally {
      setSaving(false);
    }
  }, [document, draft, onError, skill]);

  const link = useCallback(
    async (agent: SkillAgent, linked: boolean) => {
      if (!skill) return;
      try {
        const updated = await api.linkSkill(skill.name, { [agent]: linked });
        setSkill((current) =>
          current ? { ...current, links: updated.links } : current,
        );
        onError(null);
      } catch (err) {
        onError(err instanceof Error ? err.message : "Link failed");
      }
    },
    [onError, skill],
  );

  const addFile = useCallback(async () => {
    if (!skill) return;
    const path = newFile.trim();
    if (!path) return;
    try {
      const updated = await api.saveSkillFile(
        skill.name,
        path,
        isMarkdown(path)
          ? `# ${path.split("/").pop()?.replace(/\.md$/i, "") || "Reference"}\n\n`
          : "",
      );
      setSkill(updated);
      setSelected(path);
      setTab("source");
      setNewFile("");
      onError(null);
    } catch (err) {
      onError(err instanceof Error ? err.message : "Could not create file");
    }
  }, [newFile, onError, skill]);

  const removeFile = useCallback(async () => {
    if (!skill || !document) return;
    try {
      const updated = await api.deleteSkillFile(skill.name, document.path);
      setSkill(updated);
      setSelected("SKILL.md");
      setDeleteFileOpen(false);
      onError(null);
    } catch (err) {
      onError(err instanceof Error ? err.message : "Could not delete file");
    }
  }, [document, onError, skill]);

  const remove = useCallback(async () => {
    if (!skill) return;
    try {
      await api.deleteSkill(skill.name, false);
      setDeleteOpen(false);
      onError(null);
      onBack();
    } catch (err) {
      onError(err instanceof Error ? err.message : "Delete failed");
    }
  }, [onBack, onError, skill]);

  if (!skill) {
    return (
      <div className="grid gap-4">
        <Skeleton className="h-4 w-24" />
        <Skeleton className="h-8 w-1/2" />
        <div className="grid gap-4 lg:grid-cols-[280px_minmax(0,1fr)]">
          <Skeleton className="h-64 w-full" />
          <Skeleton className="h-96 w-full" />
        </div>
      </div>
    );
  }

  const linkedAgents = (Object.keys(AGENT_LABELS) as SkillAgent[]).filter(
    (agent) => skill.links[agent],
  );

  return (
    <section className="grid gap-4">
      <header className="flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between">
        <div className="min-w-0">
          <Button
            variant="ghost"
            size="sm"
            className="-ml-2 h-7 px-2"
            onClick={onBack}
          >
            <ArrowLeftIcon /> Skills
          </Button>
          <span className="mt-3 block font-mono text-[11px] font-semibold tracking-wide text-primary">
            {skill.path}
          </span>
          <h1 className="my-1 break-words text-2xl font-semibold tracking-tight sm:text-3xl">
            {skill.title}
          </h1>
          <p className="m-0 max-w-3xl text-sm leading-6 text-foreground/80">
            {skill.description || (
              <span className="text-muted-foreground">No description.</span>
            )}
          </p>
          <div className="mt-2 flex flex-wrap gap-1.5">
            <Badge tone={roleTone(skill.role)}>
              {skill.role === "core" ? "Flow" : "Standalone"}
            </Badge>
            {linkedAgents.length ? (
              linkedAgents.map((agent) => (
                <Badge tone="emerald" key={agent}>
                  {AGENT_LABELS[agent]}
                </Badge>
              ))
            ) : (
              <Badge tone="neutral">Not linked</Badge>
            )}
          </div>
        </div>
        <div className="flex shrink-0 flex-wrap items-center gap-3 lg:justify-end">
          <SkillLinks
            skill={skill}
            targets={skill.targets}
            onChange={link}
            compact
          />
          <Tooltip>
            <TooltipTrigger asChild>
              <span>
                <Button
                  variant="outline"
                  className="text-destructive hover:text-destructive"
                  disabled={skill.role === "core"}
                  onClick={() => setDeleteOpen(true)}
                >
                  <Trash2Icon /> Delete
                </Button>
              </span>
            </TooltipTrigger>
            <TooltipContent>
              {skill.role === "core"
                ? "This skill is part of the flow: it runs a workflow, or a stage hands off to it. Detach it first."
                : "Remove the skill directory and its links"}
            </TooltipContent>
          </Tooltip>
        </div>
      </header>

      {skill.warnings.length ? (
        <Card className="gap-1 border-amber-500/30 bg-amber-500/5 px-4 py-3">
          {skill.warnings.map((warning) => (
            <p
              className="m-0 flex items-start gap-1.5 text-sm text-amber-700 dark:text-amber-300"
              key={warning}
            >
              <AlertTriangleIcon className="mt-1 size-3.5 shrink-0" /> {warning}
            </p>
          ))}
        </Card>
      ) : null}

      <div className="grid gap-4 lg:grid-cols-[280px_minmax(0,1fr)]">
        <aside className="grid content-start gap-4">
          <Card className="gap-3 py-4">
            <CardHeader className="px-4">
              <CardTitle className="text-sm font-semibold">
                Files · {skill.files.length}
              </CardTitle>
            </CardHeader>
            <CardContent className="grid gap-1 px-2">
              {skill.files.map((file) => {
                const editable = skill.documents.some(
                  (doc) => doc.path === file.path,
                );
                return (
                  <button
                    className={cn(
                      "grid min-w-0 grid-cols-[16px_minmax(0,1fr)] items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm transition-colors hover:bg-accent disabled:opacity-50",
                      selected === file.path && "bg-accent font-medium",
                    )}
                    disabled={!editable}
                    key={file.path}
                    title={
                      editable
                        ? file.path
                        : `${file.path} is not an editable text file`
                    }
                    type="button"
                    onClick={() => {
                      if (dirty && !window.confirm("Discard unsaved changes?"))
                        return;
                      setSelected(file.path);
                    }}
                  >
                    <FileTextIcon className="size-4 text-muted-foreground" />
                    <span className="truncate font-mono text-xs">
                      {file.path}
                    </span>
                  </button>
                );
              })}
              <form
                className="mt-2 flex gap-1.5 px-2"
                onSubmit={(event) => {
                  event.preventDefault();
                  addFile();
                }}
              >
                <Input
                  value={newFile}
                  placeholder="references/notes.md"
                  className="h-8 font-mono text-xs"
                  onChange={(event) => setNewFile(event.target.value)}
                />
                <Button
                  type="submit"
                  variant="outline"
                  size="icon-sm"
                  aria-label="Add file"
                  disabled={!newFile.trim()}
                >
                  <FilePlusIcon />
                </Button>
              </form>
            </CardContent>
          </Card>
          <Card className="gap-3 py-4">
            <CardHeader className="px-4">
              <CardTitle className="text-sm font-semibold">Workflow</CardTitle>
            </CardHeader>
            <CardContent className="grid gap-2 px-4">
              <Select
                value={skill.workflow || NO_WORKFLOW}
                onValueChange={async (value) => {
                  try {
                    setSkill(
                      await api.setSkillWorkflow(
                        skill.name,
                        value === NO_WORKFLOW ? null : value,
                      ),
                    );
                    onError(null);
                  } catch (err) {
                    onError(
                      err instanceof Error
                        ? err.message
                        : "Could not set the workflow",
                    );
                  }
                }}
              >
                <SelectTrigger
                  className="w-full"
                  aria-label="Workflow this skill runs"
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={NO_WORKFLOW}>No workflow</SelectItem>
                  {(workflows?.workflows || []).map((item) => (
                    <SelectItem key={item.name} value={item.name}>
                      {item.title}
                      {item.default ? " · default" : ""}
                    </SelectItem>
                  ))}
                  {skill.workflow &&
                  workflows &&
                  !workflows.workflows.some(
                    (item) => item.name === skill.workflow,
                  ) ? (
                    <SelectItem value={skill.workflow}>
                      {skill.workflow} · missing
                    </SelectItem>
                  ) : null}
                </SelectContent>
              </Select>
              <p className="m-0 text-xs text-muted-foreground">
                Written to the skill's{" "}
                <code className="font-mono text-[11px]">workflow</code>{" "}
                frontmatter. An agent using this skill follows that workflow
                instead of the workspace default.
              </p>
              {skill.workflow &&
              workflows?.workflows.some(
                (item) => item.name === skill.workflow,
              ) ? (
                <Button
                  variant="outline"
                  size="sm"
                  className="w-fit"
                  onClick={() => onOpenWorkflow(skill.workflow!)}
                >
                  <ExternalLinkIcon /> Open {skill.workflow}
                </Button>
              ) : null}
            </CardContent>
          </Card>
          <Card className="gap-3 py-4">
            <CardHeader className="px-4">
              <CardTitle className="text-sm font-semibold">Metadata</CardTitle>
            </CardHeader>
            <CardContent className="grid gap-1 px-4 text-sm">
              <div className="flex justify-between gap-3">
                <span className="text-xs leading-5 text-muted-foreground">
                  Updated
                </span>
                <span className="text-xs leading-5">
                  {formatDate(skill.updated_at)}
                </span>
              </div>
              <div className="flex justify-between gap-3">
                <span className="text-xs leading-5 text-muted-foreground">
                  Content hash
                </span>
                <span className="font-mono text-xs leading-5">
                  {skill.hash}
                </span>
              </div>
              {Object.entries(skill.metadata).map(([key, value]) => (
                <div className="flex justify-between gap-3" key={key}>
                  <span className="text-xs leading-5 text-muted-foreground">
                    {key}
                  </span>
                  <span className="truncate text-xs leading-5">{value}</span>
                </div>
              ))}
            </CardContent>
          </Card>
        </aside>

        <div className="min-w-0">
          {stale ? (
            <Card className="mb-3 flex-row items-center justify-between gap-3 border-orange-500/30 bg-orange-500/5 px-4 py-2.5">
              <p className="m-0 text-sm text-orange-700 dark:text-orange-300">
                This file changed on disk while you were editing it.
              </p>
              <Button variant="outline" size="sm" onClick={() => load(true)}>
                <RotateCwIcon /> Reload from disk
              </Button>
            </Card>
          ) : null}
          <Tabs value={tab} onValueChange={setTab}>
            <div className="mb-1 flex flex-wrap items-center justify-between gap-2">
              <TabsList variant="line" className="justify-start">
                <TabsTrigger value="preview" className="flex-none">
                  Preview
                </TabsTrigger>
                <TabsTrigger value="source" className="flex-none">
                  Source
                  {dirty ? (
                    <Badge
                      tone="orange"
                      className="ml-1 px-1.5 py-0 text-[10px]"
                    >
                      unsaved
                    </Badge>
                  ) : null}
                </TabsTrigger>
              </TabsList>
              <span className="truncate font-mono text-xs text-muted-foreground">
                {selected}
              </span>
            </div>
            <TabsContent value="preview">
              <Card className="gap-0 px-5 py-4">
                {document ? (
                  isMarkdown(document.path) ? (
                    <MarkdownPreview value={draft} />
                  ) : (
                    <pre className="m-0 overflow-x-auto rounded-lg border bg-zinc-950 p-3 font-mono text-xs leading-5 text-zinc-100 dark:bg-black">
                      {draft}
                    </pre>
                  )
                ) : (
                  <p className={mutedTextClass}>
                    Select a text file to preview it.
                  </p>
                )}
              </Card>
            </TabsContent>
            <TabsContent value="source">
              <Card className="gap-3 px-4 py-4">
                <Textarea
                  value={draft}
                  rows={28}
                  spellCheck={false}
                  className="min-h-[60vh] font-mono text-xs leading-5"
                  disabled={!document}
                  onChange={(event) => setDraft(event.target.value)}
                />
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs text-muted-foreground">
                    {document?.path === "SKILL.md"
                      ? "SKILL.md must keep frontmatter with `name` and `description`."
                      : "Saved straight to the workspace file."}
                  </span>
                  <div className="flex gap-2">
                    {document && document.path !== "SKILL.md" ? (
                      <Button
                        type="button"
                        variant="outline"
                        className="text-destructive hover:text-destructive"
                        onClick={() => setDeleteFileOpen(true)}
                      >
                        <Trash2Icon /> Delete file
                      </Button>
                    ) : null}
                    <Button
                      type="button"
                      variant="outline"
                      disabled={!dirty}
                      onClick={() => document && setDraft(document.content)}
                    >
                      Revert
                    </Button>
                    <Button
                      type="button"
                      disabled={!dirty || saving}
                      onClick={save}
                    >
                      <SaveIcon /> {saving ? "Saving…" : "Save"}
                    </Button>
                  </div>
                </div>
              </Card>
            </TabsContent>
          </Tabs>
        </div>
      </div>

      <AlertDialog open={deleteOpen} onOpenChange={setDeleteOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete skill {skill.name}?</AlertDialogTitle>
            <AlertDialogDescription>
              This removes {skill.path} with its {skill.files.length} file(s)
              and unlinks it from every agent folder. Agents that already loaded
              it keep using it until their session restarts.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction variant="destructive" onClick={remove}>
              Delete
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog open={deleteFileOpen} onOpenChange={setDeleteFileOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete {document?.path}?</AlertDialogTitle>
            <AlertDialogDescription>
              The file is removed from the skill directory. This cannot be
              undone from here.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction variant="destructive" onClick={removeFile}>
              Delete file
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  );
}
