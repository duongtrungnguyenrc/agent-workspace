import { useCallback, useEffect, useMemo, useState } from "react";
import {
  ArrowLeftIcon,
  FilePlus2Icon,
  RefreshCwIcon,
  SaveIcon,
  ScrollTextIcon,
  Undo2Icon,
} from "lucide-react";
import { api } from "../lib/api";
import { formatDate } from "../lib/format";
import { Markdown } from "../lib/markdown";
import type {
  InstructionCollection,
  InstructionName,
} from "../types/workspace";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import { Badge } from "./Badge";

interface EditorState {
  content: string;
  baseline: string;
  hash: string;
  stale: boolean;
}

interface InstructionsPageProps {
  refreshKey: number;
  onBack: () => void;
  onError: (message: string | null) => void;
}

const STARTERS: Record<InstructionName, string> = {
  agents:
    "# AGENTS.md\n\n## Working Rules\n\n- Add workspace-wide agent instructions here.\n",
  projects:
    "# PROJECTS.md\n\n## Project Commands\n\n## Project Boundaries\n\n## Verification\n",
};

export function InstructionsPage({
  refreshKey,
  onBack,
  onError,
}: InstructionsPageProps) {
  const [collection, setCollection] = useState<InstructionCollection | null>(
    null,
  );
  const [selected, setSelected] = useState<InstructionName>("agents");
  const [editors, setEditors] = useState<
    Partial<Record<InstructionName, EditorState>>
  >({});
  const [saving, setSaving] = useState(false);

  const load = useCallback(async () => {
    try {
      const next = await api.instructions();
      setCollection(next);
      setEditors((current) => {
        const updated = { ...current };
        for (const document of next.instructions) {
          const editor = current[document.name];
          const dirty = editor && editor.content !== editor.baseline;
          updated[document.name] = dirty
            ? { ...editor, stale: editor.hash !== document.hash }
            : {
                content: document.content,
                baseline: document.content,
                hash: document.hash,
                stale: false,
              };
        }
        return updated;
      });
      onError(null);
    } catch (error) {
      onError(
        error instanceof Error
          ? error.message
          : "Failed to load instruction files",
      );
    }
  }, [onError]);

  useEffect(() => {
    load();
  }, [load, refreshKey]);

  const document = useMemo(
    () =>
      collection?.instructions.find((item) => item.name === selected) || null,
    [collection, selected],
  );
  const editor = editors[selected];
  const dirty = Boolean(editor && editor.content !== editor.baseline);

  const resetToDisk = useCallback(() => {
    if (!document) return;
    setEditors((current) => ({
      ...current,
      [selected]: {
        content: document.content,
        baseline: document.content,
        hash: document.hash,
        stale: false,
      },
    }));
  }, [document, selected]);

  const save = useCallback(async () => {
    if (!editor) return;
    setSaving(true);
    try {
      const saved = await api.saveInstruction(
        selected,
        editor.content,
        editor.hash,
      );
      setCollection((current) =>
        current
          ? {
              ...current,
              instructions: current.instructions.map((item) =>
                item.name === saved.name ? saved : item,
              ),
            }
          : current,
      );
      setEditors((current) => ({
        ...current,
        [selected]: {
          content: saved.content,
          baseline: saved.content,
          hash: saved.hash,
          stale: false,
        },
      }));
      onError(null);
    } catch (error) {
      onError(
        error instanceof Error
          ? error.message
          : "Could not save instruction file",
      );
      await load();
    } finally {
      setSaving(false);
    }
  }, [editor, load, onError, selected]);

  if (!collection || !document || !editor) {
    return (
      <div className="grid gap-4">
        <Skeleton className="h-7 w-48" />
        <Skeleton className="h-24 w-full" />
        <div className="grid gap-4 lg:grid-cols-2">
          <Skeleton className="h-[540px] w-full" />
          <Skeleton className="h-[540px] w-full" />
        </div>
      </div>
    );
  }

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
            <ScrollTextIcon className="size-5 text-primary" /> Workspace
            instructions
          </h1>
          <p className="m-0 max-w-3xl text-sm leading-6 text-muted-foreground">
            View and edit the root instruction files agents read before analysis
            and implementation. Saves write directly to the workspace and
            preserve external edits with a hash check.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button
            variant="outline"
            disabled={!dirty || saving}
            onClick={resetToDisk}
          >
            <Undo2Icon /> Discard
          </Button>
          <Button disabled={!dirty || saving || editor.stale} onClick={save}>
            <SaveIcon /> {saving ? "Saving..." : `Save ${document.path}`}
          </Button>
        </div>
      </header>

      <div className="grid gap-3 md:grid-cols-2">
        {collection.instructions.map((item) => {
          const itemEditor = editors[item.name];
          const itemDirty = Boolean(
            itemEditor && itemEditor.content !== itemEditor.baseline,
          );
          return (
            <button
              key={item.name}
              type="button"
              className={cn(
                "rounded-xl border bg-card p-4 text-left transition-colors hover:bg-accent/40",
                selected === item.name &&
                  "border-primary/50 bg-primary/5 ring-1 ring-primary/20",
              )}
              onClick={() => setSelected(item.name)}
            >
              <span className="flex items-center justify-between gap-3">
                <span className="font-mono text-sm font-semibold">
                  {item.path}
                </span>
                <span className="flex gap-1.5">
                  {itemDirty ? <Badge tone="orange">Unsaved</Badge> : null}
                  <Badge tone={item.exists ? "emerald" : "neutral"}>
                    {item.exists ? "On disk" : "Not created"}
                  </Badge>
                </span>
              </span>
              <span className="mt-1 block text-sm font-medium">
                {item.title}
              </span>
              <span className="mt-1 block text-xs leading-5 text-muted-foreground">
                {item.description}
              </span>
            </button>
          );
        })}
      </div>

      {editor.stale ? (
        <Card className="flex flex-col gap-3 border-orange-500/30 bg-orange-500/5 px-4 py-3 sm:flex-row sm:items-center sm:justify-between">
          <p className="m-0 text-sm text-orange-700 dark:text-orange-300">
            {document.path} changed on disk while you were editing. Reload it
            before saving.
          </p>
          <Button variant="outline" size="sm" onClick={resetToDisk}>
            <RefreshCwIcon /> Reload from disk
          </Button>
        </Card>
      ) : null}

      <div className="grid min-h-[560px] gap-4 lg:grid-cols-2">
        <Card className="grid min-h-0 grid-rows-[auto_minmax(0,1fr)] gap-3 p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <strong className="block text-sm font-semibold">
                Edit source
              </strong>
              <span className="text-xs text-muted-foreground">
                {document.exists
                  ? `Updated ${formatDate(document.updated_at || "")}`
                  : "This file will be created when saved."}
              </span>
            </div>
            {!document.exists && !editor.content ? (
              <Button
                size="sm"
                variant="outline"
                onClick={() =>
                  setEditors((current) => ({
                    ...current,
                    [selected]: { ...editor, content: STARTERS[selected] },
                  }))
                }
              >
                <FilePlus2Icon /> Create draft
              </Button>
            ) : null}
          </div>
          <Textarea
            value={editor.content}
            spellCheck={false}
            aria-label={`Edit ${document.path}`}
            placeholder={`Write ${document.path} in Markdown...`}
            className="min-h-[480px] resize-y font-mono text-xs leading-5 lg:min-h-0"
            onChange={(event) =>
              setEditors((current) => ({
                ...current,
                [selected]: { ...editor, content: event.target.value },
              }))
            }
          />
        </Card>

        <Card className="grid min-h-0 grid-rows-[auto_minmax(0,1fr)] gap-3 p-4">
          <div>
            <strong className="block text-sm font-semibold">
              Markdown preview
            </strong>
            <span className="text-xs text-muted-foreground">
              Live preview of the content agents will read.
            </span>
          </div>
          <div className="min-h-[480px] overflow-auto rounded-lg border bg-muted/30 px-4 py-3 lg:min-h-0">
            {editor.content.trim() ? (
              <Markdown value={editor.content} />
            ) : (
              <p className="m-0 text-sm text-muted-foreground">
                Nothing to preview yet.
              </p>
            )}
          </div>
        </Card>
      </div>
    </section>
  );
}
