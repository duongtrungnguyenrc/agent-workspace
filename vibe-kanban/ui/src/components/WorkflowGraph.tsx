import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Background,
  BackgroundVariant,
  Controls,
  Handle,
  MarkerType,
  Position,
  ReactFlow,
  ReactFlowProvider,
  applyNodeChanges,
  useReactFlow,
  type Connection,
  type Edge,
  type EdgeChange,
  type Node,
  type NodeChange,
  type NodeProps,
  type NodeTypes,
} from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import { FileTextIcon, Trash2Icon, WandSparklesIcon } from "lucide-react";
import type { WorkflowInput, WorkflowNodeInput } from "../types/workspace";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { tone } from "../lib/styles";
import { Badge } from "./Badge";
import {
  BLOCK_MIME,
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
  const outputs =
    node.type === "branch"
      ? node.branches.map((_, index) => branchHandle(index))
      : [NEXT_HANDLE];
  return (
    <div
      className={cn(
        "grid content-start gap-1 overflow-hidden rounded-xl border border-l-[3px] bg-card p-3 shadow-md transition-shadow",
        tone(
          node.type === "branch"
            ? "amber"
            : node.type === "workflow"
              ? "indigo"
              : gateTone[node.gate],
        ).accent,
        selected && "ring-2 ring-primary",
      )}
      style={{ width: NODE_W, height: NODE_H }}
    >
      <Handle
        type="target"
        position={Position.Top}
        className="!size-2.5 !border-2 !border-border !bg-card"
      />
      <div className="flex items-center justify-between gap-2">
        <span className="truncate font-mono text-[11px] font-semibold tracking-wide text-primary">
          {node.key}
        </span>
        <span className="flex shrink-0 gap-1">
          {isStart ? <Badge tone="violet">Start</Badge> : null}
          {node.type === "branch" ? <Badge tone="amber">Branch</Badge> : null}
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
      <Handle
        type="target"
        position={Position.Top}
        className="!size-2.5 !border-2 !border-border !bg-card"
      />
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
  /** Lets the palette outside the canvas drop a block into the middle of it. */
  addRef?: React.MutableRefObject<
    ((type: WorkflowNodeInput["type"]) => void) | null
  >;
}

function Canvas({
  workflow,
  endKey,
  selected,
  onSelect,
  onChange,
  addRef,
}: WorkflowGraphProps) {
  const flow = useReactFlow();
  /**
   * Which edges are picked. The edges themselves are derived from the document, so React Flow has nowhere to keep
   * this: without it an edge could not be selected, and an edge that cannot be selected cannot be cut.
   */
  const [pickedEdges, setPickedEdges] = useState<string[]>([]);

  const documentNodes = useMemo<Node[]>(() => {
    const positions = nodePositions(workflow, endKey);
    return [
      ...workflow.nodes.map((node) => ({
        id: node.key,
        type: "stage",
        position: positions[node.key],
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
  }, [endKey, selected, workflow]);

  /**
   * A drag has to move the card under the pointer, frame by frame, and the document is not the place to keep that: it
   * is the saved shape of the workflow, and rewriting it sixty times a second made dragging fight the hand doing it.
   * The canvas keeps the live positions and hands the document one change when the card is put down.
   */
  const [nodes, setNodes] = useState<Node[]>(documentNodes);
  const dragging = useRef(false);

  useEffect(() => {
    if (dragging.current) return;
    setNodes(documentNodes);
  }, [documentNodes]);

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
    [pickedEdges, workflow],
  );

  const onNodesChange = useCallback(
    (changes: NodeChange[]) => {
      setNodes((current) => applyNodeChanges(changes, current));
      if (
        changes.some((change) => change.type === "position" && change.dragging)
      )
        dragging.current = true;
      let next = workflow;
      for (const change of changes) {
        // The end of a drag is the one moment worth recording: a position that is settled, not passing through.
        if (change.type === "position" && change.position && !change.dragging) {
          dragging.current = false;
          next = moveNode(next, change.id, change.position);
        }
      }
      if (next !== workflow) onChange(next);
    },
    [onChange, workflow],
  );

  const onConnect = useCallback(
    (connection: Connection) => {
      onChange(
        connectNodes(
          workflow,
          connection.source,
          connection.sourceHandle,
          connection.target,
          endKey,
        ),
      );
    },
    [endKey, onChange, workflow],
  );

  const onEdgesChange = useCallback((changes: EdgeChange[]) => {
    for (const change of changes) {
      if (change.type !== "select") continue;
      setPickedEdges((current) =>
        change.selected
          ? [...new Set([...current, change.id])]
          : current.filter((id) => id !== change.id),
      );
    }
  }, []);

  const onEdgesDelete = useCallback(
    (removed: Edge[]) => {
      let next = workflow;
      for (const edge of removed)
        next = disconnectEdge(next, edge.source, edge.sourceHandle);
      setPickedEdges([]);
      onChange(next);
    },
    [onChange, workflow],
  );

  const addAt = useCallback(
    (type: WorkflowNodeInput["type"], at: { x: number; y: number }) => {
      const created = newNode(workflow, type, endKey, at);
      onChange(created.workflow);
      onSelect(created.key);
    },
    [endKey, onChange, onSelect, workflow],
  );

  // A click in the palette has no spot in mind, so the middle of what is on screen is the honest answer.
  useEffect(() => {
    if (!addRef) return;
    addRef.current = (type) => {
      const pane = document
        .querySelector(".react-flow__pane")
        ?.getBoundingClientRect();
      addAt(
        type,
        flow.screenToFlowPosition(
          pane
            ? { x: pane.left + pane.width / 2, y: pane.top + pane.height / 2 }
            : { x: window.innerWidth / 2, y: window.innerHeight / 2 },
        ),
      );
    };
    return () => {
      addRef.current = null;
    };
  }, [addAt, addRef, flow]);

  /** A block dragged out of the palette lands where it was dropped, not wherever the canvas happens to be centred. */
  const onDrop = useCallback(
    (event: React.DragEvent) => {
      const type = event.dataTransfer.getData(BLOCK_MIME);
      if (!type) return;
      event.preventDefault();
      addAt(
        type as WorkflowNodeInput["type"],
        flow.screenToFlowPosition({ x: event.clientX, y: event.clientY }),
      );
    },
    [addAt, flow],
  );

  return (
    // The height is the component's own, the way it was before: the page gives it a grid cell with no size of its
    // own, and React Flow measures its container rather than growing to fit what is in it.
    <div className="relative h-[min(720px,calc(100vh-320px))] min-h-[480px] overflow-hidden rounded-xl border">
      <ReactFlow
        onDrop={onDrop}
        onDragOver={(event) => {
          if (!event.dataTransfer.types.includes(BLOCK_MIME)) return;
          event.preventDefault();
          event.dataTransfer.dropEffect = "copy";
        }}
        nodes={nodes}
        edges={edges}
        nodeTypes={nodeTypes}
        onNodesChange={onNodesChange}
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
      <div className="pointer-events-none absolute top-3 left-3">
        <Button
          size="sm"
          variant="outline"
          className="pointer-events-auto"
          onClick={() => {
            onChange(tidyWorkflow(workflow, endKey));
            window.setTimeout(
              () => flow.fitView({ padding: 0.2, maxZoom: 0.9 }),
              0,
            );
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
