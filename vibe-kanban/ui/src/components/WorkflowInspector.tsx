import { useState } from "react";
import { PlusIcon, Trash2Icon } from "lucide-react";
import type {
  SkillSummary,
  StageGate,
  WorkflowInput,
  WorkflowNodeInput,
} from "../types/workspace";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { Markdown } from "../lib/markdown";
import { mutedTextClass } from "../lib/styles";
import { StageSkillPicker } from "./StageSkillPicker";
import { gateLabel, uniqueKey } from "./workflow-graph-model";

const GATE_HINTS: Record<StageGate, string> = {
  none: "The agent continues to the next stage on its own.",
  approval:
    "Enforced: `start` refuses a task whose execution plan is not approved.",
  local_review:
    "Enforced: `add-commit` and `pr` refuse a task the user has not confirmed.",
  ask_user: "Instruction only: the agent stops and asks before continuing.",
};

/** Renaming a stage has to follow every edge that points at it, or the workflow stops validating. */
export function renameNode(
  workflow: WorkflowInput,
  from: string,
  to: string,
): WorkflowInput {
  const retarget = (key: string) => (key === from ? to : key);
  return {
    ...workflow,
    start: retarget(workflow.start),
    nodes: workflow.nodes.map((node) => ({
      ...node,
      key: retarget(node.key),
      next: node.next ? retarget(node.next) : node.next,
      branches: node.branches.map((branch) => ({
        ...branch,
        next: retarget(branch.next),
      })),
    })),
  };
}

export function removeNode(
  workflow: WorkflowInput,
  key: string,
  endKey: string,
): WorkflowInput {
  const removed = workflow.nodes.find((node) => node.key === key);
  const fallback =
    removed?.type === "stage" && removed.next && removed.next !== key
      ? removed.next
      : endKey;
  const retarget = (target: string) => (target === key ? fallback : target);
  const nodes = workflow.nodes
    .filter((node) => node.key !== key)
    .map((node) => ({
      ...node,
      next: node.next ? retarget(node.next) : node.next,
      branches: node.branches.map((branch) => ({
        ...branch,
        next: retarget(branch.next),
      })),
    }));
  return {
    ...workflow,
    start: workflow.start === key ? nodes[0]?.key || "" : workflow.start,
    nodes,
  };
}

interface WorkflowInspectorProps {
  workflow: WorkflowInput;
  node: WorkflowNodeInput | null;
  endKey: string;
  gateOptions: StageGate[];
  skills: SkillSummary[];
  workflowNames: string[];
  onChange: (workflow: WorkflowInput) => void;
  onSelect: (key: string | null) => void;
}

export function WorkflowInspector({
  workflow,
  node,
  endKey,
  gateOptions,
  skills,
  workflowNames,
  onChange,
  onSelect,
}: WorkflowInspectorProps) {
  const [tab, setTab] = useState("write");
  if (!node) {
    return (
      <div className="grid content-start gap-2 rounded-xl border bg-card p-4">
        <strong className="text-sm font-semibold">Nothing selected</strong>
        <p className={mutedTextClass}>
          Click a stage to edit it. Drag a card to move it, drag from its right
          dot onto another card to connect them, and click a connection to
          remove it.
        </p>
      </div>
    );
  }

  const patch = (changes: Partial<WorkflowNodeInput>) =>
    onChange({
      ...workflow,
      nodes: workflow.nodes.map((item) =>
        item.key === node.key ? { ...item, ...changes } : item,
      ),
    });
  const targets = [
    ...workflow.nodes
      .filter((item) => item.key !== node.key)
      .map((item) => item.key),
    endKey,
  ];
  const isStart = workflow.start === node.key;

  return (
    <div className="grid max-h-[min(720px,calc(100vh-320px))] content-start gap-3 overflow-y-auto rounded-xl border bg-card p-4">
      <div className="flex items-center justify-between gap-2">
        <strong className="text-sm font-semibold">
          {node.type === "branch"
            ? "Branch"
            : node.type === "workflow"
              ? "Runs a workflow"
              : "Stage"}
        </strong>
        <div className="flex gap-1">
          <Button
            variant="ghost"
            size="xs"
            disabled={isStart || node.type === "branch"}
            title={
              node.type === "branch"
                ? "A workflow starts at a stage, not a branch"
                : "Start the workflow here"
            }
            onClick={() => onChange({ ...workflow, start: node.key })}
          >
            {isStart ? "Start stage" : "Set as start"}
          </Button>
          <Button
            variant="ghost"
            size="icon-xs"
            aria-label="Delete stage"
            className="text-destructive hover:text-destructive"
            disabled={workflow.nodes.length <= 1}
            onClick={() => {
              onChange(removeNode(workflow, node.key, endKey));
              onSelect(null);
            }}
          >
            <Trash2Icon />
          </Button>
        </div>
      </div>

      <div className="grid gap-1.5">
        <Label className="text-xs text-muted-foreground">Title</Label>
        <Input
          value={node.title}
          onChange={(event) => patch({ title: event.target.value })}
        />
      </div>

      <div className="grid gap-1.5">
        <Label className="text-xs text-muted-foreground">Key</Label>
        <Input
          value={node.key}
          className="font-mono text-xs"
          onChange={(event) => {
            const next = event.target.value.trim();
            if (!next || workflow.nodes.some((item) => item.key === next))
              return;
            onChange(renameNode(workflow, node.key, next));
            onSelect(next);
          }}
        />
        <span className="text-xs text-muted-foreground">
          Agents refer to stages by key; renaming updates every connection.
        </span>
      </div>

      {node.type === "workflow" ? (
        <>
          <div className="grid gap-1.5">
            <Label className="text-xs text-muted-foreground">
              Workflow to run
            </Label>
            <Select
              value={node.workflow || ""}
              onValueChange={(value) => patch({ workflow: value })}
            >
              <SelectTrigger className="w-full font-mono text-xs">
                <SelectValue placeholder="Pick a workflow" />
              </SelectTrigger>
              <SelectContent>
                {workflowNames
                  .filter((item) => item !== workflow.name)
                  .map((item) => (
                    <SelectItem
                      key={item}
                      value={item}
                      className="font-mono text-xs"
                    >
                      {item}
                    </SelectItem>
                  ))}
              </SelectContent>
            </Select>
          </div>
          <div className="grid gap-1.5">
            <Label className="text-xs text-muted-foreground">
              After it finishes
            </Label>
            <Select
              value={node.next || endKey}
              onValueChange={(value) => patch({ next: value })}
            >
              <SelectTrigger className="w-full font-mono text-xs">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {targets.map((target) => (
                  <SelectItem
                    key={target}
                    value={target}
                    className="font-mono text-xs"
                  >
                    {target === endKey
                      ? `${endKey} (hand over for good)`
                      : `back to ${target}`}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <span className="text-xs text-muted-foreground">
              Pick a stage to come back to after that workflow finishes, or `
              {endKey}` to hand the ticket over and stop here.
            </span>
          </div>
        </>
      ) : node.type === "stage" ? (
        <>
          <div className="grid gap-1.5">
            <Label className="text-xs text-muted-foreground">Gate</Label>
            <Select
              value={node.gate}
              onValueChange={(value) => patch({ gate: value as StageGate })}
            >
              <SelectTrigger className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {gateOptions.map((gate) => (
                  <SelectItem key={gate} value={gate}>
                    {gateLabel[gate]}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <span className="text-xs text-muted-foreground">
              {GATE_HINTS[node.gate]}
            </span>
          </div>
          <div className="grid gap-1.5">
            <Label className="text-xs text-muted-foreground">Next</Label>
            <Select
              value={node.next || endKey}
              onValueChange={(value) => patch({ next: value })}
            >
              <SelectTrigger className="w-full font-mono text-xs">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {targets.map((target) => (
                  <SelectItem
                    key={target}
                    value={target}
                    className="font-mono text-xs"
                  >
                    {target}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        </>
      ) : (
        <div className="grid gap-2">
          <Label className="text-xs text-muted-foreground">Conditions</Label>
          {node.branches.map((branch, index) => (
            <div className="grid gap-1.5 rounded-lg border p-2" key={index}>
              <Input
                value={branch.label}
                placeholder="When this is true…"
                className="h-8"
                onChange={(event) =>
                  patch({
                    branches: node.branches.map((item, i) =>
                      i === index
                        ? { ...item, label: event.target.value }
                        : item,
                    ),
                  })
                }
              />
              <div className="flex items-center gap-1.5">
                <Select
                  value={branch.next}
                  onValueChange={(value) =>
                    patch({
                      branches: node.branches.map((item, i) =>
                        i === index ? { ...item, next: value } : item,
                      ),
                    })
                  }
                >
                  <SelectTrigger className="h-8 w-full font-mono text-xs">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {targets.map((target) => (
                      <SelectItem
                        key={target}
                        value={target}
                        className="font-mono text-xs"
                      >
                        {target}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label="Remove condition"
                  className="text-destructive hover:text-destructive"
                  disabled={node.branches.length <= 2}
                  onClick={() =>
                    patch({
                      branches: node.branches.filter((_, i) => i !== index),
                    })
                  }
                >
                  <Trash2Icon />
                </Button>
              </div>
            </div>
          ))}
          <Button
            variant="outline"
            size="sm"
            onClick={() =>
              patch({
                branches: [
                  ...node.branches,
                  { label: "Another case", next: endKey },
                ],
              })
            }
          >
            <PlusIcon /> Add condition
          </Button>
          <span className="text-xs text-muted-foreground">
            A branch needs at least two conditions; the agent picks the first
            one that matches.
          </span>
        </div>
      )}

      <div className="grid gap-1.5">
        <Label className="text-xs text-muted-foreground">Skills</Label>
        <StageSkillPicker
          value={node.skills}
          skills={skills}
          onChange={(next) => patch({ skills: next })}
        />
        <span className="text-xs text-muted-foreground">
          Name a plugin here when this stage should always use it. Leave it
          empty to let the agent pick one by description at the decision point.
        </span>
      </div>

      <div className="grid gap-1.5">
        <div className="flex items-center justify-between gap-2">
          <Label className="text-xs text-muted-foreground">Instructions</Label>
          <Tabs value={tab} onValueChange={setTab}>
            <TabsList variant="line" className="h-7">
              <TabsTrigger value="write" className="h-6 px-2 text-xs">
                Write
              </TabsTrigger>
              <TabsTrigger value="preview" className="h-6 px-2 text-xs">
                Preview
              </TabsTrigger>
            </TabsList>
          </Tabs>
        </div>
        <Tabs value={tab} onValueChange={setTab}>
          <TabsContent value="write">
            <Textarea
              value={node.instructions}
              rows={14}
              spellCheck={false}
              placeholder="What the agent must do in this stage (Markdown)…"
              className="font-mono text-xs leading-5"
              onChange={(event) => patch({ instructions: event.target.value })}
            />
          </TabsContent>
          <TabsContent value="preview">
            <div className="max-h-96 overflow-y-auto rounded-md border bg-muted/40 px-3 py-2">
              <Markdown value={node.instructions} />
            </div>
          </TabsContent>
        </Tabs>
        <span className="text-xs text-muted-foreground">
          Markdown, including code blocks. This is what the agent reads in the
          workflow document.
        </span>
      </div>
    </div>
  );
}

export function addNodeAfter(
  workflow: WorkflowInput,
  afterKey: string,
  endKey: string,
): { workflow: WorkflowInput; key: string } {
  const taken = new Set(workflow.nodes.map((node) => node.key));
  const key = uniqueKey("stage", taken);
  const after = workflow.nodes.find((node) => node.key === afterKey);
  const node: WorkflowNodeInput = {
    key,
    title: "New stage",
    type: "stage",
    gate: "none",
    next: after?.type === "stage" ? after.next || endKey : endKey,
    branches: [],
    skills: [],
    workflow: null,
    instructions: "",
    position: null,
  };
  const nodes = workflow.nodes.map((item) =>
    item.key === afterKey && item.type === "stage"
      ? { ...item, next: key }
      : item,
  );
  return { workflow: { ...workflow, nodes: [...nodes, node] }, key };
}
