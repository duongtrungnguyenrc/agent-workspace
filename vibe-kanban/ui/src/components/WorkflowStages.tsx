import { CornerDownRightIcon, PlusIcon, Trash2Icon } from "lucide-react";
import type {
  SkillSummary,
  StageGate,
  WorkflowInput,
  WorkflowNodeInput,
} from "../types/workspace";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import { Badge } from "./Badge";
import { StageSkillPicker } from "./StageSkillPicker";
import {
  gateLabel,
  gateTone,
  nodeTargets,
  uniqueKey,
} from "./workflow-graph-model";
import { addNodeAfter, removeNode, renameNode } from "./WorkflowInspector";

/** Same breadth-first order the Markdown document uses, so the list reads like the file. */
export function flowOrder(
  workflow: WorkflowInput,
  endKey: string,
): WorkflowNodeInput[] {
  const byKey = new Map(workflow.nodes.map((node) => [node.key, node]));
  const ordered: WorkflowNodeInput[] = [];
  const seen = new Set<string>();
  const queue = byKey.has(workflow.start) ? [workflow.start] : [];
  while (queue.length) {
    const key = queue.shift()!;
    if (seen.has(key)) continue;
    seen.add(key);
    const node = byKey.get(key);
    if (!node) continue;
    ordered.push(node);
    for (const target of nodeTargets(node))
      if (target !== endKey && byKey.has(target) && !seen.has(target))
        queue.push(target);
  }
  for (const node of workflow.nodes)
    if (!seen.has(node.key)) ordered.push(node);
  return ordered;
}

interface WorkflowStagesProps {
  workflow: WorkflowInput;
  endKey: string;
  gateOptions: StageGate[];
  skills: SkillSummary[];
  workflowNames: string[];
  onChange: (workflow: WorkflowInput) => void;
}

export function WorkflowStages({
  workflow,
  endKey,
  gateOptions,
  skills,
  workflowNames,
  onChange,
}: WorkflowStagesProps) {
  const ordered = flowOrder(workflow, endKey);
  const reachable = flowReachable(workflow, endKey);
  const unreachable = new Set(
    workflow.nodes
      .filter((node) => !reachable.has(node.key))
      .map((node) => node.key),
  );
  const hasStart = workflow.nodes.some((node) => node.key === workflow.start);
  const patch = (key: string, changes: Partial<WorkflowNodeInput>) =>
    onChange({
      ...workflow,
      nodes: workflow.nodes.map((node) =>
        node.key === key ? { ...node, ...changes } : node,
      ),
    });

  return (
    <div className="grid gap-3">
      <ol className="m-0 grid list-none gap-3 p-0">
        {ordered.map((node, index) => {
          const targets = [
            ...workflow.nodes
              .filter((item) => item.key !== node.key)
              .map((item) => item.key),
            endKey,
          ];
          return (
            <li key={node.key}>
              <Card
                className={cn(
                  "gap-3 py-4",
                  unreachable.has(node.key) && "border-dashed opacity-75",
                )}
              >
                <CardHeader className="grid grid-cols-[auto_minmax(0,1fr)_auto] items-start gap-3 px-4">
                  <span className="grid size-7 place-items-center rounded-full bg-muted font-mono text-xs font-semibold tabular-nums">
                    {index + 1}
                  </span>
                  <div className="grid min-w-0 gap-2">
                    <div className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_170px]">
                      <Input
                        value={node.title}
                        aria-label="Stage title"
                        onChange={(event) =>
                          patch(node.key, { title: event.target.value })
                        }
                      />
                      <Input
                        value={node.key}
                        aria-label="Stage key"
                        className="font-mono text-xs"
                        onChange={(event) => {
                          const next = event.target.value.trim();
                          if (
                            !next ||
                            workflow.nodes.some((item) => item.key === next)
                          )
                            return;
                          onChange(renameNode(workflow, node.key, next));
                        }}
                      />
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5">
                      {workflow.start === node.key ? (
                        <Badge tone="violet">Start</Badge>
                      ) : null}
                      {node.type === "branch" ? (
                        <Badge tone="amber">Branch</Badge>
                      ) : null}
                      {node.type === "workflow" ? (
                        <Badge tone="indigo">Workflow</Badge>
                      ) : null}
                      {unreachable.has(node.key) ? (
                        <Badge tone="rose">Never reached</Badge>
                      ) : null}
                      {node.type === "workflow" ? (
                        <>
                          <Select
                            value={node.workflow || ""}
                            onValueChange={(value) =>
                              patch(node.key, { workflow: value })
                            }
                          >
                            <SelectTrigger
                              size="sm"
                              className="w-[190px] font-mono text-xs"
                              aria-label="Workflow to run"
                            >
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
                          <span className="flex items-center gap-1 text-xs text-muted-foreground">
                            <CornerDownRightIcon className="size-3.5" /> then
                          </span>
                          <Select
                            value={node.next || endKey}
                            onValueChange={(value) =>
                              patch(node.key, { next: value })
                            }
                          >
                            <SelectTrigger
                              size="sm"
                              className="w-[190px] font-mono text-xs"
                              aria-label="After it finishes"
                            >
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
                                    ? `${endKey} (hand over)`
                                    : `back to ${target}`}
                                </SelectItem>
                              ))}
                            </SelectContent>
                          </Select>
                        </>
                      ) : node.type === "stage" ? (
                        <>
                          <Select
                            value={node.gate}
                            onValueChange={(value) =>
                              patch(node.key, { gate: value as StageGate })
                            }
                          >
                            <SelectTrigger
                              size="sm"
                              className="w-[160px]"
                              aria-label="Gate"
                            >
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
                          {node.gate !== "none" ? (
                            <Badge tone={gateTone[node.gate]}>
                              {gateLabel[node.gate]}
                            </Badge>
                          ) : null}
                          <span className="flex items-center gap-1 text-xs text-muted-foreground">
                            <CornerDownRightIcon className="size-3.5" /> next
                          </span>
                          <Select
                            value={node.next || endKey}
                            onValueChange={(value) =>
                              patch(node.key, { next: value })
                            }
                          >
                            <SelectTrigger
                              size="sm"
                              className="w-[190px] font-mono text-xs"
                              aria-label="Next stage"
                            >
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
                        </>
                      ) : null}
                    </div>
                    {node.type === "branch" ? (
                      <div className="grid gap-1.5">
                        {node.branches.map((branch, branchIndex) => (
                          <div
                            className="grid grid-cols-[minmax(0,1fr)_190px_auto] items-center gap-1.5"
                            key={branchIndex}
                          >
                            <Input
                              value={branch.label}
                              placeholder="When this is true…"
                              className="h-8"
                              onChange={(event) =>
                                patch(node.key, {
                                  branches: node.branches.map((item, i) =>
                                    i === branchIndex
                                      ? { ...item, label: event.target.value }
                                      : item,
                                  ),
                                })
                              }
                            />
                            <Select
                              value={branch.next}
                              onValueChange={(value) =>
                                patch(node.key, {
                                  branches: node.branches.map((item, i) =>
                                    i === branchIndex
                                      ? { ...item, next: value }
                                      : item,
                                  ),
                                })
                              }
                            >
                              <SelectTrigger
                                size="sm"
                                className="w-full font-mono text-xs"
                                aria-label="Branch target"
                              >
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
                                patch(node.key, {
                                  branches: node.branches.filter(
                                    (_, i) => i !== branchIndex,
                                  ),
                                })
                              }
                            >
                              <Trash2Icon />
                            </Button>
                          </div>
                        ))}
                        <Button
                          variant="outline"
                          size="xs"
                          className="w-fit"
                          onClick={() =>
                            patch(node.key, {
                              branches: [
                                ...node.branches,
                                { label: "Another case", next: endKey },
                              ],
                            })
                          }
                        >
                          <PlusIcon /> Add condition
                        </Button>
                      </div>
                    ) : null}
                  </div>
                  <div className="flex items-center gap-1">
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      aria-label="Add stage after"
                      title="Add a stage after this one"
                      onClick={() =>
                        onChange(
                          addNodeAfter(workflow, node.key, endKey).workflow,
                        )
                      }
                    >
                      <PlusIcon />
                    </Button>
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      aria-label="Remove stage"
                      className="text-destructive hover:text-destructive"
                      disabled={workflow.nodes.length <= 1}
                      onClick={() =>
                        onChange(removeNode(workflow, node.key, endKey))
                      }
                    >
                      <Trash2Icon />
                    </Button>
                  </div>
                </CardHeader>
                <CardContent className="grid gap-2 px-4 sm:grid-cols-[220px_minmax(0,1fr)]">
                  <StageSkillPicker
                    value={node.skills}
                    skills={skills}
                    onChange={(next) => patch(node.key, { skills: next })}
                  />
                  <Textarea
                    value={node.instructions}
                    rows={6}
                    spellCheck={false}
                    placeholder={
                      node.type === "branch"
                        ? "Optional note about how to decide…"
                        : "What the agent must do in this stage (Markdown)…"
                    }
                    className="font-mono text-xs leading-5"
                    onChange={(event) =>
                      patch(node.key, { instructions: event.target.value })
                    }
                  />
                </CardContent>
              </Card>
            </li>
          );
        })}
      </ol>
      <div className="flex gap-2">
        <Button
          variant="outline"
          onClick={() => {
            const key = uniqueKey(
              "stage",
              new Set(workflow.nodes.map((node) => node.key)),
            );
            onChange({
              ...workflow,
              nodes: [
                ...workflow.nodes,
                {
                  key,
                  title: "New stage",
                  type: "stage",
                  gate: "none",
                  next: endKey,
                  branches: [],
                  skills: [],
                  workflow: null,
                  instructions: "",
                  position: null,
                },
              ],
            });
          }}
        >
          <PlusIcon /> Add stage
        </Button>
        <Button
          variant="outline"
          onClick={() => {
            const key = uniqueKey(
              "run_workflow",
              new Set(workflow.nodes.map((node) => node.key)),
            );
            onChange({
              ...workflow,
              nodes: [
                ...workflow.nodes,
                {
                  key,
                  title: "Run another workflow",
                  type: "workflow",
                  gate: "none",
                  next: endKey,
                  branches: [],
                  skills: [],
                  workflow: null,
                  instructions: "",
                  position: null,
                },
              ],
            });
          }}
        >
          <PlusIcon /> Add workflow call
        </Button>
        <Button
          variant="outline"
          onClick={() => {
            const key = uniqueKey(
              "branch",
              new Set(workflow.nodes.map((node) => node.key)),
            );
            onChange({
              ...workflow,
              nodes: [
                ...workflow.nodes,
                {
                  key,
                  title: "New decision?",
                  type: "branch",
                  gate: "none",
                  next: null,
                  branches: [
                    { label: "Yes", next: endKey },
                    { label: "No", next: endKey },
                  ],
                  skills: [],
                  workflow: null,
                  instructions: "",
                  position: null,
                },
              ],
            });
          }}
        >
          <PlusIcon /> Add branch
        </Button>
      </div>
      {hasStart ? null : (
        <p className="m-0 text-sm text-destructive">
          This workflow has no start stage. Pick one in the Graph tab.
        </p>
      )}
    </div>
  );
}

function flowReachable(workflow: WorkflowInput, endKey: string) {
  return new Set(flowOrderReachable(workflow, endKey));
}

function flowOrderReachable(workflow: WorkflowInput, endKey: string): string[] {
  const byKey = new Map(workflow.nodes.map((node) => [node.key, node]));
  const seen = new Set<string>();
  const queue = byKey.has(workflow.start) ? [workflow.start] : [];
  while (queue.length) {
    const key = queue.shift()!;
    if (seen.has(key)) continue;
    seen.add(key);
    for (const target of nodeTargets(byKey.get(key)!))
      if (target !== endKey && byKey.has(target) && !seen.has(target))
        queue.push(target);
  }
  return [...seen];
}
