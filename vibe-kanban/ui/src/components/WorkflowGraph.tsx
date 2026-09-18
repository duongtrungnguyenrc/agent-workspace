import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  FileTextIcon,
  GitBranchIcon,
  MinusIcon,
  PlusIcon,
  Trash2Icon,
  WandSparklesIcon,
  WorkflowIcon,
  ZoomInIcon,
} from "lucide-react";
import type {
  StageGate,
  WorkflowInput,
  WorkflowNodeInput,
} from "../types/workspace";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { tone } from "../lib/styles";
import { Badge } from "./Badge";

// Top-to-bottom flowchart: depth is a row, the stages that share a depth spread across the row.
const NODE_W = 250;
const NODE_H = 118;
const COL_GAP = 300;
const ROW_GAP = 186;
const END_W = 96;
const END_H = 40;

export const gateTone: Record<StageGate, string> = {
  none: "neutral",
  approval: "emerald",
  local_review: "orange",
  ask_user: "amber",
};

export const gateLabel: Record<StageGate, string> = {
  none: "No gate",
  approval: "Plan approval",
  local_review: "Local review",
  ask_user: "Ask the user",
};

export function nodeTargets(node: WorkflowNodeInput): string[] {
  return node.type === "branch"
    ? node.branches.map((branch) => branch.next)
    : node.next
      ? [node.next]
      : [];
}

export function uniqueKey(prefix: string, taken: Set<string>) {
  if (!taken.has(prefix)) return prefix;
  let index = 2;
  while (taken.has(`${prefix}_${index}`)) index += 1;
  return `${prefix}_${index}`;
}

/** Layered left-to-right layout used for nodes the file has no saved position for. */
export function autoLayout(workflow: WorkflowInput, endKey: string) {
  const byKey = new Map(workflow.nodes.map((node) => [node.key, node]));
  const depth = new Map<string, number>();
  const queue: Array<[string, number]> = byKey.has(workflow.start)
    ? [[workflow.start, 0]]
    : [];
  while (queue.length) {
    const [key, level] = queue.shift()!;
    if (depth.has(key)) continue;
    depth.set(key, level);
    for (const target of nodeTargets(byKey.get(key)!)) {
      if (target !== endKey && byKey.has(target) && !depth.has(target))
        queue.push([target, level + 1]);
    }
  }
  let orphanLevel = Math.max(-1, ...[...depth.values()]) + 1;
  for (const node of workflow.nodes)
    if (!depth.has(node.key)) depth.set(node.key, orphanLevel);
  const columns = new Map<number, string[]>();
  for (const node of workflow.nodes) {
    const level = depth.get(node.key) ?? 0;
    columns.set(level, [...(columns.get(level) || []), node.key]);
  }
  const positions: Record<string, { x: number; y: number }> = {};
  for (const [level, keys] of columns) {
    keys.forEach((key, index) => {
      positions[key] = {
        x: index * COL_GAP - ((keys.length - 1) * COL_GAP) / 2,
        y: level * ROW_GAP,
      };
    });
  }
  return positions;
}

interface WorkflowGraphProps {
  workflow: WorkflowInput;
  endKey: string;
  selected: string | null;
  onSelect: (key: string | null) => void;
  onChange: (workflow: WorkflowInput) => void;
}

type Interaction =
  | {
      mode: "pan";
      pointerId: number;
      startX: number;
      startY: number;
      viewX: number;
      viewY: number;
    }
  | { mode: "drag"; pointerId: number; key: string; dx: number; dy: number }
  | {
      mode: "connect";
      pointerId: number;
      from: string;
      branch: number | null;
      x: number;
      y: number;
    };

export function WorkflowGraph({
  workflow,
  endKey,
  selected,
  onSelect,
  onChange,
}: WorkflowGraphProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [view, setView] = useState({ x: 0, y: 0, zoom: 0.7 });
  const [interaction, setInteraction] = useState<Interaction | null>(null);
  const [selectedEdge, setSelectedEdge] = useState<{
    from: string;
    branch: number | null;
  } | null>(null);
  const fittedRef = useRef<string | null>(null);

  const positions = useMemo(() => {
    const auto = autoLayout(workflow, endKey);
    const result: Record<string, { x: number; y: number }> = {};
    for (const node of workflow.nodes)
      result[node.key] = node.position || auto[node.key] || { x: 0, y: 0 };
    return result;
  }, [endKey, workflow]);

  const endPosition = useMemo(() => {
    const values = Object.values(positions);
    if (!values.length) return { x: 0, y: ROW_GAP };
    const usesEnd = workflow.nodes
      .filter((node) => nodeTargets(node).includes(endKey))
      .map((node) => positions[node.key]);
    const anchor = usesEnd.length ? usesEnd : values;
    return {
      x:
        anchor.reduce((sum, position) => sum + position.x, 0) / anchor.length +
        (NODE_W - END_W) / 2,
      y: Math.max(...values.map((position) => position.y)) + ROW_GAP,
    };
  }, [endKey, positions, workflow.nodes]);

  // Frame the whole workflow the first time it is shown, then leave the view to the user.
  useEffect(() => {
    const element = containerRef.current;
    if (!element || fittedRef.current === workflow.name) return;
    const rect = element.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    fittedRef.current = workflow.name;
    const points = [
      ...Object.values(positions).map((position) => ({
        ...position,
        w: NODE_W,
        h: NODE_H,
      })),
      { ...endPosition, w: END_W, h: END_H },
    ];
    const minX = Math.min(...points.map((point) => point.x));
    const maxX = Math.max(...points.map((point) => point.x + point.w));
    const minY = Math.min(...points.map((point) => point.y));
    const maxY = Math.max(...points.map((point) => point.y + point.h));
    // Fit the width so parallel branches are both visible, then start at the top: a flow is read downwards.
    const zoom = Math.max(
      0.5,
      Math.min(0.8, (rect.width - 120) / Math.max(maxX - minX, 1)),
    );
    setView({
      x: rect.width / 2 - ((minX + maxX) / 2) * zoom,
      y: 40 - minY * zoom,
      zoom,
    });
  }, [endPosition, positions, workflow.name]);

  const rectFor = useCallback(
    (key: string) =>
      key === endKey
        ? { x: endPosition.x, y: endPosition.y, w: END_W, h: END_H }
        : {
            x: positions[key]?.x ?? 0,
            y: positions[key]?.y ?? 0,
            w: NODE_W,
            h: NODE_H,
          },
    [endKey, endPosition, positions],
  );

  const outputPoint = useCallback(
    (key: string, branch: number | null) => {
      const rect = rectFor(key);
      const node = workflow.nodes.find((item) => item.key === key);
      if (node?.type === "branch" && branch !== null) {
        const count = Math.max(node.branches.length, 1);
        return {
          x: rect.x + (rect.w * (branch + 1)) / (count + 1),
          y: rect.y + rect.h,
        };
      }
      return { x: rect.x + rect.w / 2, y: rect.y + rect.h };
    },
    [rectFor, workflow.nodes],
  );

  const inputPoint = useCallback(
    (key: string) => {
      const rect = rectFor(key);
      return { x: rect.x + rect.w / 2, y: rect.y };
    },
    [rectFor],
  );

  const toGraph = useCallback(
    (clientX: number, clientY: number) => {
      const rect = containerRef.current?.getBoundingClientRect();
      if (!rect) return { x: 0, y: 0 };
      return {
        x: (clientX - rect.left - view.x) / view.zoom,
        y: (clientY - rect.top - view.y) / view.zoom,
      };
    },
    [view],
  );

  const patchNode = useCallback(
    (key: string, patch: Partial<WorkflowNodeInput>) => {
      onChange({
        ...workflow,
        nodes: workflow.nodes.map((node) =>
          node.key === key ? { ...node, ...patch } : node,
        ),
      });
    },
    [onChange, workflow],
  );

  const connect = useCallback(
    (from: string, branch: number | null, target: string) => {
      const node = workflow.nodes.find((item) => item.key === from);
      if (!node || target === from) return;
      if (node.type === "branch" && branch !== null) {
        patchNode(from, {
          branches: node.branches.map((item, index) =>
            index === branch ? { ...item, next: target } : item,
          ),
        });
      } else {
        patchNode(from, { next: target });
      }
    },
    [patchNode, workflow.nodes],
  );

  useEffect(() => {
    const element = containerRef.current;
    if (!element) return;
    const onWheel = (event: WheelEvent) => {
      event.preventDefault();
      const rect = element.getBoundingClientRect();
      const localX = event.clientX - rect.left;
      const localY = event.clientY - rect.top;
      setView((current) => {
        const zoom = Math.max(
          0.25,
          Math.min(2, current.zoom * Math.exp(-event.deltaY * 0.0015)),
        );
        return {
          x: localX - ((localX - current.x) / current.zoom) * zoom,
          y: localY - ((localY - current.y) / current.zoom) * zoom,
          zoom,
        };
      });
    };
    element.addEventListener("wheel", onWheel, { passive: false });
    return () => element.removeEventListener("wheel", onWheel);
  }, []);

  const removeEdge = useCallback(() => {
    if (!selectedEdge) return;
    const node = workflow.nodes.find((item) => item.key === selectedEdge.from);
    if (!node) return;
    if (node.type === "branch" && selectedEdge.branch !== null) {
      if (node.branches.length <= 2) return;
      patchNode(node.key, {
        branches: node.branches.filter(
          (_, index) => index !== selectedEdge.branch,
        ),
      });
    } else {
      patchNode(node.key, { next: endKey });
    }
    setSelectedEdge(null);
  }, [endKey, patchNode, selectedEdge, workflow.nodes]);

  const addNode = useCallback(
    (type: "stage" | "branch" | "workflow") => {
      const taken = new Set(workflow.nodes.map((node) => node.key));
      const key = uniqueKey(
        type === "branch"
          ? "branch"
          : type === "workflow"
            ? "run_workflow"
            : "stage",
        taken,
      );
      const rect = containerRef.current?.getBoundingClientRect();
      const center = rect
        ? toGraph(rect.left + rect.width / 2, rect.top + rect.height / 2)
        : { x: 0, y: 0 };
      const node: WorkflowNodeInput = {
        key,
        title:
          type === "branch"
            ? "New decision?"
            : type === "workflow"
              ? "Run another workflow"
              : "New stage",
        type,
        gate: "none",
        next: type === "branch" ? null : endKey,
        branches:
          type === "branch"
            ? [
                { label: "Yes", next: endKey },
                { label: "No", next: endKey },
              ]
            : [],
        skills: [],
        workflow: null,
        instructions: "",
        position: {
          x: Math.round(center.x - NODE_W / 2),
          y: Math.round(center.y - NODE_H / 2),
        },
      };
      onChange({ ...workflow, nodes: [...workflow.nodes, node] });
      onSelect(key);
    },
    [endKey, onChange, onSelect, toGraph, workflow],
  );

  const tidy = useCallback(() => {
    const auto = autoLayout(
      {
        ...workflow,
        nodes: workflow.nodes.map((node) => ({ ...node, position: null })),
      },
      endKey,
    );
    onChange({
      ...workflow,
      nodes: workflow.nodes.map((node) => ({
        ...node,
        position: auto[node.key] || node.position,
      })),
    });
  }, [endKey, onChange, workflow]);

  const edges = workflow.nodes.flatMap((node) =>
    node.type === "branch"
      ? node.branches.map((branch, index) => ({
          from: node.key,
          branch: index,
          to: branch.next,
          label: branch.label,
        }))
      : node.next
        ? [
            {
              from: node.key,
              branch: null as number | null,
              to: node.next,
              label: "",
            },
          ]
        : [],
  );

  const pending =
    interaction?.mode === "connect"
      ? {
          start: outputPoint(interaction.from, interaction.branch),
          end: { x: interaction.x, y: interaction.y },
        }
      : null;

  return (
    <div
      className="relative h-[min(720px,calc(100vh-320px))] min-h-[480px] overflow-hidden rounded-xl border bg-[radial-gradient(circle_at_1px_1px,var(--color-border)_1px,transparent_0)] [background-size:22px_22px]"
      ref={containerRef}
      tabIndex={0}
      onKeyDown={(event) => {
        if (event.key === "Backspace" || event.key === "Delete") removeEdge();
      }}
    >
      <div className="absolute top-3 left-3 z-10 flex flex-wrap items-center gap-1 rounded-lg border bg-card p-1 shadow-sm">
        <Button variant="ghost" size="sm" onClick={() => addNode("stage")}>
          <PlusIcon /> Stage
        </Button>
        <Button variant="ghost" size="sm" onClick={() => addNode("branch")}>
          <GitBranchIcon /> Branch
        </Button>
        <Button variant="ghost" size="sm" onClick={() => addNode("workflow")}>
          <WorkflowIcon /> Workflow
        </Button>
        <Button variant="ghost" size="sm" onClick={tidy}>
          <WandSparklesIcon /> Tidy up
        </Button>
      </div>
      <div className="absolute top-3 right-3 z-10 flex items-center gap-1 rounded-lg border bg-card p-1 shadow-sm">
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label="Zoom out"
          onClick={() =>
            setView((current) => ({
              ...current,
              zoom: Math.max(0.25, current.zoom / 1.25),
            }))
          }
        >
          <MinusIcon />
        </Button>
        <span className="min-w-10 text-center text-xs text-muted-foreground tabular-nums">
          {Math.round(view.zoom * 100)}%
        </span>
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label="Zoom in"
          onClick={() =>
            setView((current) => ({
              ...current,
              zoom: Math.min(2, current.zoom * 1.25),
            }))
          }
        >
          <ZoomInIcon />
        </Button>
      </div>
      {selectedEdge ? (
        <div className="absolute bottom-3 left-1/2 z-10 flex -translate-x-1/2 items-center gap-2 rounded-lg border bg-card px-3 py-1.5 text-xs shadow-sm">
          <span className="text-muted-foreground">Connection selected</span>
          <Button
            variant="ghost"
            size="xs"
            className="text-destructive hover:text-destructive"
            onClick={removeEdge}
          >
            <Trash2Icon /> Remove
          </Button>
        </div>
      ) : null}

      <svg
        className={cn(
          "h-full w-full touch-none",
          interaction?.mode === "pan" ? "cursor-grabbing" : "cursor-grab",
        )}
        onPointerDown={(event) => {
          event.currentTarget.setPointerCapture(event.pointerId);
          setSelectedEdge(null);
          onSelect(null);
          setInteraction({
            mode: "pan",
            pointerId: event.pointerId,
            startX: event.clientX,
            startY: event.clientY,
            viewX: view.x,
            viewY: view.y,
          });
        }}
        onPointerMove={(event) => {
          if (!interaction || interaction.pointerId !== event.pointerId) return;
          if (interaction.mode === "pan") {
            setView((current) => ({
              ...current,
              x: interaction.viewX + event.clientX - interaction.startX,
              y: interaction.viewY + event.clientY - interaction.startY,
            }));
            return;
          }
          const point = toGraph(event.clientX, event.clientY);
          if (interaction.mode === "drag") {
            patchNode(interaction.key, {
              position: {
                x: Math.round(point.x - interaction.dx),
                y: Math.round(point.y - interaction.dy),
              },
            });
            return;
          }
          setInteraction({ ...interaction, x: point.x, y: point.y });
        }}
        onPointerUp={(event) => {
          if (interaction?.mode === "connect") {
            const point = toGraph(event.clientX, event.clientY);
            const target = [
              ...workflow.nodes.map((node) => node.key),
              endKey,
            ].find((key) => {
              const rect = rectFor(key);
              return (
                point.x >= rect.x &&
                point.x <= rect.x + rect.w &&
                point.y >= rect.y &&
                point.y <= rect.y + rect.h
              );
            });
            if (target) connect(interaction.from, interaction.branch, target);
          }
          setInteraction(null);
        }}
        onPointerCancel={() => setInteraction(null)}
      >
        <defs>
          <marker
            id="wf-arrow"
            markerWidth="10"
            markerHeight="10"
            refX="9"
            refY="3"
            orient="auto"
          >
            <path d="M0,0 L0,6 L9,3 z" className="fill-border" />
          </marker>
          <marker
            id="wf-arrow-active"
            markerWidth="10"
            markerHeight="10"
            refX="9"
            refY="3"
            orient="auto"
          >
            <path d="M0,0 L0,6 L9,3 z" className="fill-primary" />
          </marker>
        </defs>
        <g transform={`translate(${view.x}, ${view.y}) scale(${view.zoom})`}>
          {edges.map((edge) => {
            const start = outputPoint(edge.from, edge.branch);
            const end = inputPoint(edge.to);
            const active =
              selectedEdge?.from === edge.from &&
              selectedEdge?.branch === edge.branch;
            const curve = Math.max(50, Math.abs(end.y - start.y) / 2);
            const path = `M ${start.x} ${start.y} C ${start.x} ${start.y + curve}, ${end.x} ${end.y - curve}, ${end.x} ${end.y}`;
            const midX = (start.x + end.x) / 2;
            const midY = (start.y + end.y) / 2;
            return (
              <g key={`${edge.from}-${edge.branch ?? "next"}`}>
                <path
                  className={cn(
                    "fill-none stroke-[2.5]",
                    active ? "stroke-primary" : "stroke-border",
                  )}
                  d={path}
                  markerEnd={`url(#${active ? "wf-arrow-active" : "wf-arrow"})`}
                />
                <path
                  className="fill-none stroke-transparent stroke-[16] cursor-pointer"
                  d={path}
                  onPointerDown={(event) => {
                    event.stopPropagation();
                    setSelectedEdge({ from: edge.from, branch: edge.branch });
                  }}
                />
                {edge.label ? (
                  <foreignObject
                    x={midX - 80}
                    y={midY - 16}
                    width={160}
                    height={34}
                  >
                    <div className="flex justify-center">
                      <span
                        className={cn(
                          "max-w-full truncate rounded-full border bg-card px-2 py-0.5 text-[11px] font-medium shadow-sm",
                          active
                            ? "border-primary text-primary"
                            : "text-muted-foreground",
                        )}
                        title={edge.label}
                      >
                        {edge.label}
                      </span>
                    </div>
                  </foreignObject>
                ) : null}
              </g>
            );
          })}

          {pending ? (
            <path
              className="fill-none stroke-primary stroke-[2.5] [stroke-dasharray:6_4]"
              d={`M ${pending.start.x} ${pending.start.y} C ${pending.start.x} ${pending.start.y + 70}, ${pending.end.x} ${pending.end.y - 70}, ${pending.end.x} ${pending.end.y}`}
            />
          ) : null}

          <g>
            <rect
              className="fill-muted stroke-border"
              x={endPosition.x}
              y={endPosition.y}
              width={END_W}
              height={END_H}
              rx={20}
            />
            <text
              className="fill-muted-foreground text-[13px] font-medium"
              x={endPosition.x + END_W / 2}
              y={endPosition.y + END_H / 2 + 4}
              textAnchor="middle"
            >
              End
            </text>
          </g>

          {workflow.nodes.map((node) => {
            const position = positions[node.key];
            const isStart = workflow.start === node.key;
            const isSelected = selected === node.key;
            const outputs =
              node.type === "branch"
                ? node.branches.map((_, index) => index)
                : [null];
            return (
              <g key={node.key}>
                <foreignObject
                  x={position.x}
                  y={position.y}
                  width={NODE_W}
                  height={NODE_H}
                >
                  <div
                    className={cn(
                      "grid h-full cursor-grab content-start gap-1 overflow-hidden rounded-xl border border-l-[3px] bg-card p-3 shadow-md transition-shadow active:cursor-grabbing",
                      tone(
                        node.type === "branch"
                          ? "amber"
                          : node.type === "workflow"
                            ? "indigo"
                            : gateTone[node.gate],
                      ).accent,
                      isSelected && "ring-2 ring-primary",
                    )}
                    onPointerDown={(event) => {
                      event.stopPropagation();
                      (
                        event.currentTarget.closest("svg") as SVGSVGElement
                      ).setPointerCapture(event.pointerId);
                      const point = toGraph(event.clientX, event.clientY);
                      setSelectedEdge(null);
                      onSelect(node.key);
                      setInteraction({
                        mode: "drag",
                        pointerId: event.pointerId,
                        key: node.key,
                        dx: point.x - position.x,
                        dy: point.y - position.y,
                      });
                    }}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="truncate font-mono text-[11px] font-semibold tracking-wide text-primary">
                        {node.key}
                      </span>
                      <span className="flex shrink-0 gap-1">
                        {isStart ? <Badge tone="violet">Start</Badge> : null}
                        {node.type === "branch" ? (
                          <Badge tone="amber">Branch</Badge>
                        ) : null}
                        {node.type === "workflow" ? (
                          <Badge tone="indigo">Workflow</Badge>
                        ) : null}
                      </span>
                    </div>
                    <strong className="line-clamp-2 text-sm leading-5 font-semibold">
                      {node.title}
                    </strong>
                    <span className="flex flex-wrap items-center gap-1">
                      {node.type === "stage" && node.gate !== "none" ? (
                        <Badge tone={gateTone[node.gate]}>
                          {gateLabel[node.gate]}
                        </Badge>
                      ) : null}
                      {node.type === "workflow" ? (
                        <span className="truncate font-mono text-[10px] text-indigo-600 dark:text-indigo-400">
                          {node.workflow || "pick a workflow"}
                          {node.next && node.next !== endKey ? " ↩" : ""}
                        </span>
                      ) : null}
                      {node.skills.map((skill) => (
                        <Badge key={skill} tone="teal">
                          {skill}
                        </Badge>
                      ))}
                      {node.instructions.trim() ? (
                        <span className="flex items-center gap-0.5 text-[10px] text-muted-foreground">
                          <FileTextIcon className="size-3" /> instructions
                        </span>
                      ) : null}
                    </span>
                  </div>
                </foreignObject>
                <circle
                  className="fill-card stroke-border stroke-2"
                  cx={position.x + NODE_W / 2}
                  cy={position.y}
                  r={5}
                />
                {outputs.map((branch) => {
                  const point = outputPoint(node.key, branch);
                  return (
                    <circle
                      className="cursor-crosshair fill-primary stroke-card stroke-2"
                      cx={point.x}
                      cy={point.y}
                      key={`${node.key}-out-${branch ?? "next"}`}
                      r={6}
                      onPointerDown={(event) => {
                        event.stopPropagation();
                        (
                          event.currentTarget.closest("svg") as SVGSVGElement
                        ).setPointerCapture(event.pointerId);
                        const graphPoint = toGraph(
                          event.clientX,
                          event.clientY,
                        );
                        onSelect(node.key);
                        setInteraction({
                          mode: "connect",
                          pointerId: event.pointerId,
                          from: node.key,
                          branch,
                          x: graphPoint.x,
                          y: graphPoint.y,
                        });
                      }}
                    />
                  );
                })}
              </g>
            );
          })}
        </g>
      </svg>
    </div>
  );
}
