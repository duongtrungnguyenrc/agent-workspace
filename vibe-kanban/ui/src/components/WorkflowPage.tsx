import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangleIcon,
  ArrowLeftIcon,
  PlusIcon,
  SaveIcon,
  StarIcon,
  Trash2Icon,
  WorkflowIcon,
} from "lucide-react";
import { api } from "../lib/api";
import { formatDate, formatStatus, ticketCode } from "../lib/format";
import { Markdown } from "../lib/markdown";
import { mutedTextClass, statusTone, ticketCodeClass } from "../lib/styles";
import type {
  SkillSummary,
  Workflow,
  WorkflowCollection,
  WorkflowInput,
  WorkflowNodeInput,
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
import { WorkflowTelemetryPanel } from "./WorkflowTelemetryPanel";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import { Badge } from "./Badge";
import { WorkflowBlocks } from "./WorkflowBlocks";
import { WorkflowGraph } from "./WorkflowGraph";
import { WorkflowInspector } from "./WorkflowInspector";
import { WorkflowStages } from "./WorkflowStages";

interface WorkflowPageProps {
  name: string | null;
  refreshKey: number;
  onBack: () => void;
  onSelectWorkflow: (name: string) => void;
  onOpenTicket: (id: number) => void;
  onError: (message: string | null) => void;
}

const KEY_PATTERN = /^[a-z0-9][a-z0-9_-]{0,63}$/;

function toInput(workflow: Workflow): WorkflowInput {
  return {
    name: workflow.name,
    title: workflow.title,
    description: workflow.description,
    intro: workflow.intro,
    default: workflow.default,
    settings: { ...workflow.settings },
    start: workflow.start,
    nodes: workflow.nodes.map(
      ({
        key,
        title,
        type,
        gate,
        next,
        branches,
        skills,
        workflow: target,
        instructions,
        position,
      }) => ({
        key,
        title,
        type,
        gate,
        next,
        branches: branches.map((branch) => ({ ...branch })),
        skills: [...(skills || [])],
        workflow: target || null,
        instructions,
        position: position ? { ...position } : null,
      }),
    ),
  };
}

function problems(
  draft: WorkflowInput,
  endKey: string,
  workflowNames: string[],
): string[] {
  const issues: string[] = [];
  const keys = new Set<string>();
  for (const node of draft.nodes) {
    if (!KEY_PATTERN.test(node.key))
      issues.push(`"${node.key}" is not a valid stage key`);
    if (keys.has(node.key)) issues.push(`Duplicate stage key "${node.key}"`);
    keys.add(node.key);
    if (!node.title.trim()) issues.push(`Stage ${node.key} needs a title`);
    if (node.type === "branch" && node.branches.length < 2)
      issues.push(`Branch ${node.key} needs at least two conditions`);
    if (
      node.type === "branch" &&
      node.branches.some((branch) => !branch.label.trim())
    )
      issues.push(`Branch ${node.key} has a condition without a label`);
    for (const skill of node.skills)
      if (!/^[a-z0-9][a-z0-9-]*$/.test(skill))
        issues.push(`Stage ${node.key} names an invalid skill "${skill}"`);
    if (node.type === "workflow") {
      if (!node.workflow)
        issues.push(
          `Stage ${node.key} runs another workflow but does not say which one`,
        );
      else if (node.workflow === draft.name)
        issues.push(
          `Stage ${node.key} runs its own workflow, which would never finish`,
        );
      else if (workflowNames.length && !workflowNames.includes(node.workflow))
        issues.push(
          `Stage ${node.key} runs "${node.workflow}", which does not exist`,
        );
    }
  }
  for (const node of draft.nodes) {
    const targets =
      node.type === "branch"
        ? node.branches.map((branch) => branch.next)
        : node.next
          ? [node.next]
          : [];
    for (const target of targets)
      if (target !== endKey && !keys.has(target))
        issues.push(
          `Stage ${node.key} points at "${target}", which does not exist`,
        );
  }
  if (!keys.has(draft.start)) issues.push("The workflow has no start stage");
  return [...new Set(issues)];
}

export function WorkflowPage({
  name,
  refreshKey,
  onBack,
  onSelectWorkflow,
  onOpenTicket,
  onError,
}: WorkflowPageProps) {
  const [collection, setCollection] = useState<WorkflowCollection | null>(null);
  const [skills, setSkills] = useState<SkillSummary[]>([]);
  const [draft, setDraft] = useState<WorkflowInput | null>(null);
  const [baseline, setBaseline] = useState<WorkflowInput | null>(null);
  const [selectedNode, setSelectedNode] = useState<string | null>(null);
  // How the palette beside the canvas drops a block into the middle of it.
  const addBlock = useRef<((type: WorkflowNodeInput["type"]) => void) | null>(
    null,
  );
  const [tab, setTab] = useState("graph");
  const [saving, setSaving] = useState(false);
  const [stale, setStale] = useState(false);
  const [composerOpen, setComposerOpen] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);

  const workflow = useMemo(
    () =>
      collection?.workflows.find(
        (item) => item.name === (name || collection.default_workflow),
      ) ||
      collection?.workflows[0] ||
      null,
    [collection, name],
  );
  const endKey = workflow?.end_key || "end";
  const dirty = Boolean(
    draft && baseline && JSON.stringify(draft) !== JSON.stringify(baseline),
  );
  const workflowNames = useMemo(
    () => (collection?.workflows || []).map((item) => item.name),
    [collection],
  );
  const issues = useMemo(
    () => (draft ? problems(draft, endKey, workflowNames) : []),
    [draft, endKey, workflowNames],
  );

  const load = useCallback(
    async (force = false) => {
      try {
        const next = await api.workflows();
        setCollection((current) => {
          const currentWorkflow = current?.workflows.find(
            (item) => item.name === (name || current.default_workflow),
          );
          const nextWorkflow = next.workflows.find(
            (item) => item.name === currentWorkflow?.name,
          );
          const editing = Boolean(
            draft &&
            baseline &&
            JSON.stringify(draft) !== JSON.stringify(baseline),
          );
          if (
            editing &&
            !force &&
            nextWorkflow &&
            currentWorkflow &&
            nextWorkflow.version !== currentWorkflow.version
          ) {
            // Keep the unsaved edit and let the banner offer a reload.
            setStale(true);
            return {
              ...next,
              workflows: next.workflows.map((item) =>
                item.name === currentWorkflow.name ? currentWorkflow : item,
              ),
            };
          }
          if (!editing || force) {
            const target =
              next.workflows.find(
                (item) => item.name === (name || next.default_workflow),
              ) || next.workflows[0];
            if (target) {
              setDraft(toInput(target));
              setBaseline(toInput(target));
            }
            setStale(false);
          }
          return next;
        });
        onError(null);
      } catch (err) {
        onError(
          err instanceof Error ? err.message : "Failed to load workflows",
        );
      }
    },
    [baseline, draft, name, onError],
  );

  useEffect(() => {
    load();
    api
      .skills()
      .then((result) => setSkills(result.skills))
      .catch(() => setSkills([]));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [refreshKey, name]);

  const save = useCallback(async () => {
    if (!draft || issues.length) return;
    setSaving(true);
    try {
      const saved = await api.saveWorkflow(draft.name, draft);
      setBaseline(toInput(saved));
      setDraft(toInput(saved));
      setStale(false);
      await load(true);
      onError(null);
    } catch (err) {
      onError(err instanceof Error ? err.message : "Save failed");
    } finally {
      setSaving(false);
    }
  }, [draft, issues.length, load, onError]);

  if (!collection || !workflow || !draft) {
    return (
      <div className="grid gap-4">
        <Skeleton className="h-4 w-24" />
        <Skeleton className="h-8 w-1/2" />
        <Skeleton className="h-24 w-full" />
        <Skeleton className="h-96 w-full" />
      </div>
    );
  }

  const selected =
    draft.nodes.find((node) => node.key === selectedNode) || null;
  const drift = collection.drift || [];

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
            <ArrowLeftIcon /> Board
          </Button>
          <h1 className="mt-2 mb-1 flex items-center gap-2 text-2xl font-semibold tracking-tight">
            <WorkflowIcon className="size-5 text-primary" /> Task workflows
          </h1>
          <p className="m-0 max-w-2xl text-sm text-muted-foreground">
            Each workflow is a Markdown document under{" "}
            <code className="font-mono text-xs">{collection.root}</code> that
            agents read with{" "}
            <code className="font-mono text-xs">pnpm vk workflow</code>. A skill
            runs the workflow it names in its frontmatter.
          </p>
          <div className="mt-2 flex flex-wrap items-center gap-1.5">
            <Badge tone="violet" className="font-mono">
              v{workflow.version}
            </Badge>
            <Badge tone={workflow.source === "file" ? "sky" : "neutral"}>
              {workflow.source === "file"
                ? workflow.path
                : "Built-in default, not saved yet"}
            </Badge>
            <Badge
              tone={workflow.effective_gates.approval ? "emerald" : "rose"}
            >
              Approval gate{" "}
              {workflow.effective_gates.approval
                ? workflow.gates.approval
                  ? "on"
                  : "on via a called workflow"
                : "off"}
            </Badge>
            <Badge
              tone={workflow.effective_gates.local_review ? "emerald" : "rose"}
            >
              Local review gate{" "}
              {workflow.effective_gates.local_review
                ? workflow.gates.local_review
                  ? "on"
                  : "on via a called workflow"
                : "off"}
            </Badge>
            {workflow.calls.length ? (
              <Badge tone="indigo">calls {workflow.calls.join(", ")}</Badge>
            ) : null}
            {workflow.updated_at ? (
              <span className="text-xs text-muted-foreground">
                Saved {formatDate(workflow.updated_at)}
              </span>
            ) : null}
          </div>
        </div>
        <div className="flex shrink-0 flex-wrap items-center gap-2 lg:justify-end">
          <Select value={workflow.name} onValueChange={onSelectWorkflow}>
            <SelectTrigger className="w-56" aria-label="Workflow">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {collection.workflows.map((item) => (
                <SelectItem key={item.name} value={item.name}>
                  {item.title}
                  {item.default ? " · default" : ""}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Button
            variant="outline"
            size="icon"
            aria-label="New workflow"
            title="New workflow"
            onClick={() => setComposerOpen(true)}
          >
            <PlusIcon />
          </Button>
          <Button
            variant="outline"
            size="icon"
            aria-label="Make default"
            title={
              workflow.default
                ? "This is the default workflow"
                : "Make this the default workflow"
            }
            disabled={workflow.default}
            onClick={async () => {
              try {
                await api.setDefaultWorkflow(workflow.name);
                await load(true);
              } catch (err) {
                onError(
                  err instanceof Error
                    ? err.message
                    : "Could not set the default workflow",
                );
              }
            }}
          >
            <StarIcon
              className={cn(workflow.default && "fill-primary text-primary")}
            />
          </Button>
          <Button
            variant="outline"
            size="icon"
            aria-label="Delete workflow"
            className="text-destructive hover:text-destructive"
            disabled={
              workflow.source !== "file" || collection.workflows.length <= 1
            }
            onClick={() => setDeleteOpen(true)}
          >
            <Trash2Icon />
          </Button>
          <Button
            variant="outline"
            disabled={!dirty}
            onClick={() => baseline && setDraft(baseline)}
          >
            Discard
          </Button>
          <Button
            disabled={!dirty || issues.length > 0 || saving}
            onClick={save}
          >
            <SaveIcon /> {saving ? "Saving…" : "Save workflow"}
          </Button>
        </div>
      </header>

      {stale ? (
        <Card className="flex-row items-center justify-between gap-3 border-orange-500/30 bg-orange-500/5 px-4 py-2.5">
          <p className="m-0 text-sm text-orange-700 dark:text-orange-300">
            This workflow changed on disk while you were editing. Saving now
            overwrites it.
          </p>
          <Button variant="outline" size="sm" onClick={() => load(true)}>
            Reload from disk
          </Button>
        </Card>
      ) : null}

      {issues.length ? (
        <Card className="gap-1 border-destructive/30 bg-destructive/5 px-4 py-3">
          <strong className="text-sm font-semibold text-destructive">
            Fix before saving
          </strong>
          {issues.map((issue) => (
            <p className="m-0 text-sm text-destructive" key={issue}>
              {issue}
            </p>
          ))}
        </Card>
      ) : null}

      {drift.length ? (
        <Card className="gap-2 border-amber-500/30 bg-amber-500/5 px-4 py-3">
          <p className="m-0 flex items-center gap-1.5 text-sm font-semibold text-amber-700 dark:text-amber-300">
            <AlertTriangleIcon className="size-4" /> {drift.length} running task
            {drift.length === 1 ? "" : "s"} have not picked up your changes
          </p>
          <p className={mutedTextClass}>
            Only changes you make here interrupt a running task. Each agent is
            warned on its next command for the task and told to run{" "}
            <code className="font-mono text-xs">pnpm vk reload &lt;id&gt;</code>
            .
          </p>
          <ul className="m-0 grid list-none gap-1 p-0">
            {drift.map((item) => (
              <li
                className="flex flex-wrap items-center gap-2 text-sm"
                key={item.ticket_id}
              >
                <button
                  className={cn(ticketCodeClass, "hover:underline")}
                  type="button"
                  onClick={() => onOpenTicket(item.ticket_id)}
                >
                  {ticketCode({ id: item.ticket_id, type: "task" })}
                </button>
                <span className="min-w-0 truncate">{item.title}</span>
                <Badge tone={statusTone[item.status]} className="capitalize">
                  {formatStatus(item.status)}
                </Badge>
                <span className="text-xs text-muted-foreground">
                  {item.revisions
                    .map(
                      (revision) =>
                        `${revision.kind} ${revision.name} (${revision.change})`,
                    )
                    .join(", ")}
                </span>
              </li>
            ))}
          </ul>
        </Card>
      ) : null}

      <Tabs value={tab} onValueChange={setTab}>
        <TabsList variant="line" className="mb-1 justify-start">
          <TabsTrigger value="graph" className="flex-none">
            Graph
          </TabsTrigger>
          <TabsTrigger value="stages" className="flex-none">
            Stages
            <Badge tone="neutral" className="ml-1 px-1.5 py-0 text-[10px]">
              {draft.nodes.length}
            </Badge>
          </TabsTrigger>
          <TabsTrigger value="document" className="flex-none">
            Document
          </TabsTrigger>
        </TabsList>

        <TabsContent
          value="graph"
          className="grid gap-3 lg:grid-cols-[minmax(0,1fr)_320px]"
        >
          <WorkflowGraph
            workflow={draft}
            endKey={endKey}
            selected={selectedNode}
            onSelect={setSelectedNode}
            onChange={setDraft}
            addRef={addBlock}
          />
          <div className="grid content-start gap-3">
            <WorkflowBlocks onAdd={(type) => addBlock.current?.(type)} />
            <WorkflowInspector
              workflow={draft}
              node={selected}
              endKey={endKey}
              gateOptions={workflow.gate_options}
              skills={skills}
              workflowNames={workflowNames}
              onChange={setDraft}
              onSelect={setSelectedNode}
            />
          </div>
        </TabsContent>

        <TabsContent value="stages" className="grid gap-4">
          <WorkflowTelemetryPanel name={draft?.name || ""} onError={onError} />
          <Card className="gap-3 py-4">
            <CardHeader className="px-4">
              <CardTitle className="text-sm font-semibold">Settings</CardTitle>
            </CardHeader>
            <CardContent className="grid gap-3 px-4 sm:grid-cols-2">
              <div className="grid gap-1.5">
                <Label className="text-xs text-muted-foreground">
                  Base branch
                </Label>
                <Input
                  value={draft.settings.base_branch}
                  placeholder="Not used by this workflow"
                  className="font-mono text-xs"
                  onChange={(event) =>
                    setDraft({
                      ...draft,
                      settings: {
                        ...draft.settings,
                        base_branch: event.target.value,
                      },
                    })
                  }
                />
                <span className="text-xs text-muted-foreground">
                  Working branches are created from and merged back into this
                  branch. Leave empty when the workflow never touches Git.
                </span>
              </div>
              <div className="grid gap-1.5">
                <Label className="text-xs text-muted-foreground">
                  Implementation scope
                </Label>
                <Input
                  value={draft.settings.implementation_scope}
                  placeholder="Not used by this workflow"
                  className="font-mono text-xs"
                  onChange={(event) =>
                    setDraft({
                      ...draft,
                      settings: {
                        ...draft.settings,
                        implementation_scope: event.target.value,
                      },
                    })
                  }
                />
                <span className="text-xs text-muted-foreground">
                  Glob the agent may change. Leave empty when the workflow
                  changes no code.
                </span>
              </div>
              <div className="grid gap-1.5 sm:col-span-2">
                <Label className="text-xs text-muted-foreground">
                  Description
                </Label>
                <Input
                  value={draft.description}
                  onChange={(event) =>
                    setDraft({ ...draft, description: event.target.value })
                  }
                />
              </div>
              <div className="grid gap-1.5 sm:col-span-2">
                <Label className="text-xs text-muted-foreground">Intro</Label>
                <Textarea
                  value={draft.intro}
                  rows={2}
                  placeholder="Optional paragraph at the top of the document…"
                  onChange={(event) =>
                    setDraft({ ...draft, intro: event.target.value })
                  }
                />
              </div>
            </CardContent>
          </Card>
          <WorkflowStages
            workflow={draft}
            endKey={endKey}
            gateOptions={workflow.gate_options}
            skills={skills}
            workflowNames={workflowNames}
            onChange={setDraft}
          />
        </TabsContent>

        <TabsContent value="document">
          <Card className="gap-2 px-5 py-4">
            <p className={mutedTextClass}>
              The saved file at{" "}
              <code className="font-mono text-xs">{workflow.path}</code>, which
              is exactly what{" "}
              <code className="font-mono text-xs">
                pnpm vk workflow {workflow.name}
              </code>{" "}
              prints{dirty ? ". Save to include your edits." : "."}
            </p>
            <Markdown
              value={workflow.rendered.replace(/^---[\s\S]*?---\n/, "")}
            />
          </Card>
        </TabsContent>
      </Tabs>

      <Sheet open={composerOpen} onOpenChange={setComposerOpen}>
        <SheetContent
          side="right"
          className="w-full gap-0 overflow-y-auto sm:max-w-lg"
        >
          <SheetHeader>
            <SheetTitle>New workflow</SheetTitle>
            <SheetDescription>
              Starts as a copy of an existing workflow so you only change what
              differs.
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
              try {
                const created = await api.createWorkflow({
                  name: data.name.trim(),
                  title: data.title.trim() || undefined,
                  description: data.description.trim() || undefined,
                  copy_from: data.copy_from,
                });
                form.reset();
                setComposerOpen(false);
                onError(null);
                onSelectWorkflow(created.name);
              } catch (err) {
                onError(err instanceof Error ? err.message : "Create failed");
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
                placeholder="hotfix"
                className="font-mono"
              />
              <span className="text-xs text-muted-foreground">
                Becomes the file name under {collection.root}.
              </span>
            </div>
            <div className="grid gap-1.5">
              <Label className="text-xs text-muted-foreground">Title</Label>
              <Input name="title" placeholder="Hotfix" />
            </div>
            <div className="grid gap-1.5">
              <Label className="text-xs text-muted-foreground">
                Description
              </Label>
              <Input
                name="description"
                placeholder="Fast path for production incidents."
              />
            </div>
            <div className="grid gap-1.5">
              <Label className="text-xs text-muted-foreground">
                Copy stages from
              </Label>
              <select
                name="copy_from"
                className="h-9 rounded-md border border-input bg-transparent px-3 text-sm"
                defaultValue={workflow.name}
              >
                {collection.workflows.map((item) => (
                  <option key={item.name} value={item.name}>
                    {item.title}
                  </option>
                ))}
              </select>
            </div>
            <SheetFooter className="flex-row justify-end px-0">
              <Button type="submit">Create workflow</Button>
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

      <AlertDialog open={deleteOpen} onOpenChange={setDeleteOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              Delete the {workflow.title} workflow?
            </AlertDialogTitle>
            <AlertDialogDescription>
              This removes {workflow.path}. Tasks that named it fall back to the
              default workflow, and skills that name it need updating.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              onClick={async () => {
                try {
                  await api.deleteWorkflow(workflow.name);
                  setDeleteOpen(false);
                  onSelectWorkflow(
                    collection.workflows.find(
                      (item) => item.name !== workflow.name,
                    )?.name || "",
                  );
                  await load(true);
                } catch (err) {
                  onError(err instanceof Error ? err.message : "Delete failed");
                }
              }}
            >
              Delete
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  );
}
