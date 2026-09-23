import { GitBranchIcon, SquarePlusIcon, WorkflowIcon } from "lucide-react";
import type { WorkflowNodeInput } from "../types/workspace";
import { cn } from "@/lib/utils";
import { BLOCK_MIME } from "./workflow-graph-model";

type BlockType = WorkflowNodeInput["type"];

const BLOCKS: Array<{
  type: BlockType;
  label: string;
  hint: string;
  icon: typeof WorkflowIcon;
  accent: string;
}> = [
  {
    type: "stage",
    label: "Stage",
    hint: "A step the agent works through, and the gate that holds it.",
    icon: SquarePlusIcon,
    accent: "border-l-emerald-500/60",
  },
  {
    type: "branch",
    label: "Branch",
    hint: "A question with a way out for each answer.",
    icon: GitBranchIcon,
    accent: "border-l-amber-500/60",
  },
  {
    type: "workflow",
    label: "Sub-workflow",
    hint: "Hands over to another workflow, and optionally comes back.",
    icon: WorkflowIcon,
    accent: "border-l-indigo-500/60",
  },
];

/**
 * The pieces a workflow is built from.
 *
 * Adding a stage used to mean finding a small button floating over the canvas and then hunting for where the new card
 * landed. Here the blocks are listed with what each one is for, and putting one down is a drag to the spot it belongs
 * — or a click, when the spot does not matter yet.
 */
export function WorkflowBlocks({
  onAdd,
}: {
  onAdd: (type: BlockType) => void;
}) {
  return (
    <div className="grid content-start gap-2 rounded-xl border bg-card p-3">
      <div className="grid gap-0.5">
        <strong className="text-sm font-semibold">Blocks</strong>
        <p className="m-0 text-xs text-muted-foreground">
          Drag one onto the canvas, or click to drop it in the middle.
        </p>
      </div>
      {BLOCKS.map((block) => (
        <button
          key={block.type}
          type="button"
          draggable
          onDragStart={(event) => {
            event.dataTransfer.setData(BLOCK_MIME, block.type);
            event.dataTransfer.effectAllowed = "copy";
          }}
          onClick={() => onAdd(block.type)}
          className={cn(
            "grid cursor-grab gap-0.5 rounded-lg border border-l-[3px] bg-background p-2.5 text-left transition-colors hover:bg-accent/60 active:cursor-grabbing",
            block.accent,
          )}
        >
          <span className="flex items-center gap-1.5 text-xs font-semibold">
            <block.icon className="size-3.5" />
            {block.label}
          </span>
          <span className="text-[11px] leading-4 text-muted-foreground">
            {block.hint}
          </span>
        </button>
      ))}
    </div>
  );
}
