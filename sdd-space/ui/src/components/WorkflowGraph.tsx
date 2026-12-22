import { useCallback, useMemo, useState } from "react";
import {
  Background,
  BackgroundVariant,
  Controls,
  Handle,
  MarkerType,
  Position,
  ReactFlow,
  ReactFlowProvider,
  useReactFlow,
  type Connection,
  type Edge,
  type EdgeChange,
  type Node,
  type NodeChange,
  type NodeProps,
  type NodeTypes,
  type OnNodeDrag,
} from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import { FileTextIcon, GitBranchIcon, Trash2Icon, WandSparklesIcon, WorkflowIcon } from "lucide-react";
import type { WorkflowInput, WorkflowNodeInput } from "../types/workspace";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { tone } from "../lib/styles";
import { Badge } from "./Badge";
import {
  NEXT_HANDLE,
  NODE_H,
  NODE_W,
  branchHandle,
  connectNodes,
  disconnectEdge,
  endPosition,
  gateLabel,
  gateTone,
  handleBranchIndex,
  moveNode,
  newNode,
  nodePositions,
  tidyWorkflow,
  updateDragPositions,
  workflowEdgeSignature,
  workflowEdges,
} from "./workflow-graph-model";

type StageData = {
  node: WorkflowNodeInput;
  isStart: boolean;
  endKey: string;
};

/** The card a stage is drawn as. The handles are what React Flow wires together; the rest is what a person reads. */
function StageNode({ data, selected }: NodeProps<Node<StageData>>) {
  const { node, isStart, endKey } = data;
  const outputs = node.type === "branch" ? node.branches.map((_, index) => branchHandle(index)) : [NEXT_HANDLE];
  return (
    <div
      className={cn(
        "grid content-start gap-1 overflow-hidden rounded-xl border border-l-[3px] bg-card p-3 shadow-md transition-shadow",
        tone(node.type === "branch" ? "amber" : node.type === "workflow" ? "indigo" : gateTone[node.gate]).accent,
        selected && "ring-2 ring-primary",
      )}
      style={{ width: NODE_W, height: NODE_H }}
    >
      <Handle type="target" position={Position.Top} className="!size-2.5 !border-2 !border-border !bg-card" />
      <div className="flex items-center justify-between gap-2">
        <span className="truncate font-mono text-[11px] font-semibold tracking-wide text-primary">{node.key}</span>
        <span className="flex shrink-0 gap-1">
          {isStart ? <Badge tone="violet">Start</Badge> : null}
          {node.type === "branch" ? <Badge tone="amber">Branch</Badge> : null}
          {node.type === "workflow" ? <Badge tone="indigo">Workflow</Badge> : null}
        </span>
      </div>
      <strong className="line-clamp-2 text-sm leading-5 font-semibold">{node.title}</strong>
      <span className="flex flex-wrap items-center gap-1">
        {node.type === "stage" && node.gate !== "none" ? (
          <Badge tone={gateTone[node.gate]}>{gateLabel[node.gate]}</Badge>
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
        {node.capabilities?.map((capability) => (
          <Badge key={`capability:${capability}`} tone="indigo">
            {capability}
          </Badge>
        ))}
        {node.instructions.trim() ? (
          <span className="flex items-center gap-0.5 text-[10px] text-muted-foreground">
            <FileTextIcon className="size-3" /> instructions
          </span>
        ) : null}
      </span>
      {outputs.map((handle, index) => (
        <Handle
          key={handle}
          id={handle}
          type="source"
          position={Position.Bottom}
          // A branch's cases spread along the bottom edge, so which one is being dragged is visible.
          style={{ left: `${((index + 1) / (outputs.length + 1)) * 100}%` }}
          className="!size-3 !border-2 !border-card !bg-primary"
        />
      ))}
    </div>
  );
}

function EndNode() {
  return (
    <div className="grid h-10 w-24 place-items-center rounded-full border bg-muted text-[13px] font-medium text-muted-foreground">
      <Handle type="target" position={Position.Top} className="!size-2.5 !border-2 !border-border !bg-card" />
      End
    </div>
  );
}

const nodeTypes: NodeTypes = { stage: StageNode, end: EndNode };

interface WorkflowGraphProps {
  workflow: WorkflowInput;
  endKey: string;
  selected: string | null;
  onSelect: (key: string | null) => void;
  onChange: (workflow: WorkflowInput) => void;
}

function Canvas({ workflow, endKey, selected, onSelect, onChange }: WorkflowGraphProps) {
  const flow = useReactFlow();
  /**
   * Which edges are picked. The edges themselves are derived from the document, so React Flow has nowhere to keep
   * this: without it an edge could not be selected, and an edge that cannot be selected cannot be cut.
   */
  const [pickedEdges, setPickedEdges] = useState<string[]>([]);
  const [dragPositions, setDragPositions] = useState<Record<string, { x: number; y: number }>>({});

  const nodes = useMemo<Node[]>(() => {
    const positions = nodePositions(workflow, endKey);
    return [
      ...workflow.nodes.map((node) => ({
        id: node.key,
        type: "stage",
        position: dragPositions[node.key] || positions[node.key],
        selected: selected === node.key,
        data: { node, isStart: workflow.start === node.key, endKey },
        // Measured up front so the first fit frames the real shape rather than guessing.
        width: NODE_W,
        height: NODE_H,
      })),
      {
        id: endKey,
        type: "end",
        position: endPosition(workflow, endKey),
        data: {},
        selectable: false,
        deletable: false,
        draggable: false,
        width: 96,
        height: 40,
      },
    ];
  }, [dragPositions, endKey, selected, workflow]);

  const edgeSignature = workflowEdgeSignature(workflow);
  const edges = useMemo<Edge[]>(
    () =>
      workflowEdges(workflow).map((edge) => ({
        ...edge,
        selected: pickedEdges.includes(edge.id),
        type: "smoothstep",
        markerEnd: { type: MarkerType.ArrowClosed, width: 18, height: 18 },
        labelShowBg: true,
        labelBgPadding: [6, 2] as [number, number],
        labelBgBorderRadius: 10,
      })),
    [edgeSignature, pickedEdges],
  );

  const onNodesChange = useCallback((changes: NodeChange[]) => {
    const positions = changes.flatMap((change) =>
      change.type === "position" && change.position ? [{ id: change.id, position: change.position }] : [],
    );
    if (positions.length) setDragPositions((current) => updateDragPositions(current, positions));
  }, []);

  const onNodeDragStop = useCallback<OnNodeDrag<Node>>(
    (_event, node) => {
      onChange(moveNode(workflow, node.id, node.position));
      setDragPositions((current) => {
        const next = { ...current };
        delete next[node.id];
        return next;
      });
    },
    [onChange, workflow],
  );

  const onConnect = useCallback(
    (connection: Connection) => {
      onChange(connectNodes(workflow, connection.source, connection.sourceHandle, connection.target, endKey));
    },
    [endKey, onChange, workflow],
  );

  const onEdgesChange = useCallback((changes: EdgeChange[]) => {
    for (const change of changes) {
      if (change.type !== "select") continue;
      setPickedEdges((current) =>
        change.selected ? [...new Set([...current, change.id])] : current.filter((id) => id !== change.id),
      );
    }
  }, []);

  const onEdgesDelete = useCallback(
    (removed: Edge[]) => {
      let next = workflow;
      for (const edge of removed) next = disconnectEdge(next, edge.source, edge.sourceHandle);
      setPickedEdges([]);
      onChange(next);
    },
    [onChange, workflow],
  );

  const add = useCallback(
    (type: WorkflowNodeInput["type"]) => {
      const { x, y } = flow.screenToFlowPosition({
        x: window.innerWidth / 2,
        y: window.innerHeight / 2,
      });
      const created = newNode(workflow, type, endKey, { x, y });
      onChange(created.workflow);
      onSelect(created.key);
    },
    [endKey, flow, onChange, onSelect, workflow],
  );

  return (
    // The height is the component's own, the way it was before: the page gives it a grid cell with no size of its
    // own, and React Flow measures its container rather than growing to fit what is in it.
    <div className="relative h-[min(720px,calc(100vh-320px))] min-h-[480px] overflow-hidden rounded-xl border">
      <ReactFlow
        nodes={nodes}
        edges={edges}
        nodeTypes={nodeTypes}
        onNodesChange={onNodesChange}
        onNodeDragStop={onNodeDragStop}
        onEdgesChange={onEdgesChange}
        onConnect={onConnect}
        onEdgesDelete={onEdgesDelete}
        onNodeClick={(_event, node) => onSelect(node.id)}
        onPaneClick={() => {
          onSelect(null);
          setPickedEdges([]);
        }}
        fitView
        fitViewOptions={{ padding: 0.2, maxZoom: 0.9 }}
        minZoom={0.2}
        maxZoom={2}
        proOptions={{ hideAttribution: true }}
        deleteKeyCode={["Backspace", "Delete"]}
        className="bg-muted/20"
      >
        <Background variant={BackgroundVariant.Dots} gap={18} size={1} />
        <Controls showInteractive={false} className="!shadow-md" />
      </ReactFlow>
      <div className="pointer-events-none absolute top-3 left-3 flex flex-wrap gap-1.5">
        <Button size="sm" variant="secondary" className="pointer-events-auto" onClick={() => add("stage")}>
          <WorkflowIcon /> Stage
        </Button>
        <Button size="sm" variant="secondary" className="pointer-events-auto" onClick={() => add("branch")}>
          <GitBranchIcon /> Branch
        </Button>
        <Button size="sm" variant="secondary" className="pointer-events-auto" onClick={() => add("workflow")}>
          <WorkflowIcon /> Sub-workflow
        </Button>
        <Button
          size="sm"
          variant="outline"
          className="pointer-events-auto"
          onClick={() => {
            onChange(tidyWorkflow(workflow, endKey));
            window.setTimeout(() => flow.fitView({ padding: 0.2, maxZoom: 0.9 }), 0);
          }}
        >
          <WandSparklesIcon /> Tidy
        </Button>
      </div>
      {selected && selected !== endKey ? (
        <div className="pointer-events-none absolute right-3 bottom-3">
          <Button
            size="sm"
            variant="outline"
            className="pointer-events-auto text-destructive"
            onClick={() => {
              onChange({
                ...workflow,
                nodes: workflow.nodes.filter((node) => node.key !== selected),
              });
              onSelect(null);
            }}
          >
            <Trash2Icon /> Remove {selected}
          </Button>
        </div>
      ) : null}
    </div>
  );
}

/**
 * The workflow as a flowchart you can rearrange.
 *
 * It was a hand-rolled SVG canvas carrying its own pan, zoom, drag and connect code. React Flow does that part, and
 * does it better — keyboard deletion, selection, a minimap-free control bar, handles that snap — so what is left here
 * is the translation between the document and the graph, which lives in `workflow-graph-model.ts`.
 */
export function WorkflowGraph(props: WorkflowGraphProps) {
  return (
    <ReactFlowProvider>
      <Canvas {...props} />
    </ReactFlowProvider>
  );
}
