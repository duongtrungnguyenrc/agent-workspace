import { Camera, Geometry, Mesh, Orbit, Program, Renderer, Transform, Vec3, type AttributeMap } from "ogl";
import {
  activeNode,
  adjacentEdges,
  detectLowPowerDevice,
  graphKey,
  type KnowledgeGraph,
} from "./knowledge-graph-model";

const colors: Record<string, number> = {
  requirement: 0x60a5fa,
  decision: 0xc084fc,
  invariant: 0xfbbf24,
  specification: 0x818cf8,
  work_item: 0x38bdf8,
  board_ticket: 0x34d399,
  module: 0x2dd4bf,
  component: 0x2dd4bf,
  api: 0x34d399,
  evidence: 0xfb923c,
  source_ticket: 0xa1a1aa,
  source_artifact: 0xa1a1aa,
};

const nodeVertex = `
attribute vec3 position, aColor;
attribute float aRadius, aOpacity, aFocus, aAlert;
uniform mat4 modelViewMatrix, projectionMatrix;
uniform float uHeight, uMaxPoint, uTime, uMotion;
varying vec3 vColor;
varying float vOpacity, vFocus, vAlert;
void main() {
  vec4 view = modelViewMatrix * vec4(position, 1.0);
  float pulse = 1.0 + uMotion * aFocus * 0.045 * sin(uTime * 5.0);
  gl_Position = projectionMatrix * view;
  gl_PointSize = clamp(1.8 * aRadius * pulse * uHeight * projectionMatrix[1][1] / max(0.05, -view.z), 3.0, uMaxPoint);
  vColor = aColor; vOpacity = aOpacity; vFocus = aFocus; vAlert = aAlert;
}`;

const nodeFragment = `
precision mediump float;
uniform float uHalo;
varying vec3 vColor;
varying float vOpacity, vFocus, vAlert;
void main() {
  vec2 p = (gl_PointCoord - 0.5) * 2.0;
  float r = length(p);
  if (r > 1.0 || vOpacity < 0.01) discard;
  if (uHalo > 0.5) {
    float glow = max(0.0, 1.0 - r);
    float ring = 1.0 - smoothstep(0.025, 0.08, abs(r - 0.72));
    vec3 alertColor = vAlert > 1.5 ? vec3(0.98, 0.57, 0.24) : vec3(0.98, 0.75, 0.14);
    vec3 haloColor = vAlert > 0.5 ? mix(vColor, alertColor, 0.85) : vColor;
    float haloAlpha = pow(glow, 2.0) * 0.28 + vFocus * ring * 0.45;
    float alertAlpha = vAlert > 0.5 ? ring * 0.82 : 0.0;
    gl_FragColor = vec4(haloColor, max(haloAlpha, alertAlpha) * vOpacity);
  } else {
    if (r > 0.56) discard;
    vec2 xy = p / 0.56;
    vec3 normal = vec3(xy.x, -xy.y, sqrt(max(0.0, 1.0 - dot(xy, xy))));
    float light = max(0.0, dot(normal, normalize(vec3(-0.5, 0.7, 1.0))));
    float rim = pow(1.0 - normal.z, 3.0);
    vec3 color = vColor * (0.45 + light * 0.7) + mix(vColor, vec3(1.0), 0.4) * rim * 0.5;
    gl_FragColor = vec4(color, vOpacity * (1.0 - smoothstep(0.52, 0.56, r)));
  }
}`;

const edgeVertex = `
attribute vec3 position, aColor;
attribute float aOpacity, aAlong, aDashed, aFlow;
uniform mat4 modelViewMatrix, projectionMatrix;
varying vec3 vColor;
varying float vOpacity, vAlong, vDashed, vFlow;
void main() {
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  vColor = aColor; vOpacity = aOpacity; vAlong = aAlong; vDashed = aDashed; vFlow = aFlow;
}`;

const edgeFragment = `
precision mediump float;
uniform float uTime, uMotion;
varying vec3 vColor;
varying float vOpacity, vAlong, vDashed, vFlow;
void main() {
  if (vDashed > 0.5 && fract(vAlong * 9.0) > 0.58) discard;
  float phase = fract(vAlong * sign(vFlow) - uTime * 0.72 + 0.5);
  float pulse = pow(1.0 - abs(phase - 0.5) * 2.0, 14.0) * abs(vFlow) * uMotion;
  gl_FragColor = vec4(mix(vColor, vec3(1.0, 0.97, 0.82), pulse), min(1.0, vOpacity + pulse * 0.4));
}`;

const starVertex = `
attribute vec3 position;
attribute float aSize;
uniform mat4 modelViewMatrix, projectionMatrix;
uniform float uDpr;
void main() {
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  gl_PointSize = aSize * uDpr;
}`;

const starFragment = `
precision mediump float;
void main() {
  float r = length(gl_PointCoord - 0.5) * 2.0;
  gl_FragColor = vec4(0.57, 0.68, 0.87, (1.0 - smoothstep(0.0, 1.0, r)) * 0.23);
}`;

export type FocusProjection = { x: number; y: number; radius: number; width: number; height: number };

export type CameraAction = "focus" | "fit" | "in" | "out";
export type PlaybackVisualSignal = {
  stepId: number;
  activeKey: string;
  label: string;
  tone: string;
  createdNow: boolean;
  parentKey?: string | null;
};
export type GraphViewport = {
  backend: "WebGL2" | "WebGL" | "Canvas";
  lowPower: boolean;
  update: (
    graph: KnowledgeGraph,
    selectedEdge: string | undefined,
    playback?: PlaybackVisualSignal,
  ) => void;
  cameraAction: (action: CameraAction) => void;
  setPaused: (paused: boolean) => void;
  dispose: () => void;
};

type NodeVisual = {
  origin: Vec3;
  position: Vec3;
  destination: Vec3;
  born: number;
  radius: number;
  opacity: number;
  focus: boolean;
  near: boolean;
  visited: boolean;
  alert: number;
  labelText: string;
  labelClass: string;
  screen: Vec3;
  screenRadius: number;
};
type Flight = {
  from: Vec3;
  target: Vec3;
  fromEye: Vec3;
  eye: Vec3;
  arc: Vec3;
  started: number;
  duration: number;
};
type EdgeVisual = {
  key: string;
  subject: NodeVisual;
  object: NodeVisual;
  offset: number;
  color: number;
  opacity: number;
  dashed: boolean;
  flow: number;
  points: Vec3[];
};

const revealDuration = 420;
const pulseDuration = 750;
const pulseToneHex: Record<string, string> = {
  emerald: "#34d399",
  orange: "#fb923c",
  amber: "#fbbf24",
  violet: "#c084fc",
  rose: "#fb7185",
  sky: "#38bdf8",
};
const playbackPillClasses: Record<string, string> = {
  emerald: "border-emerald-400/70 bg-emerald-950/90 text-emerald-100",
  orange: "border-orange-400/70 bg-orange-950/90 text-orange-100",
  amber: "border-amber-400/70 bg-amber-950/90 text-amber-100",
  violet: "border-purple-400/70 bg-purple-950/90 text-purple-100",
  rose: "border-rose-400/70 bg-rose-950/90 text-rose-100",
  sky: "border-sky-400/70 bg-sky-950/90 text-sky-100",
};
const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));
const smooth = (t: number) => t * t * (3 - 2 * t);
const vector = ({ x, y, z }: { x: number; y: number; z: number }) => new Vec3(x, y, z);
const rgb = (color: number) => [((color >> 16) & 255) / 255, ((color >> 8) & 255) / 255, (color & 255) / 255];

function pointToSegment(x: number, y: number, a: Vec3, b: Vec3) {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const t = clamp(((x - a.x) * dx + (y - a.y) * dy) / (dx * dx + dy * dy || 1), 0, 1);
  return Math.hypot(x - a.x - t * dx, y - a.y - t * dy);
}

export function createGraphViewport(
  host: HTMLDivElement,
  onNode: (key: string) => void,
  onEdge: (key: string) => void,
  onUnavailable: (reason: string) => void,
  onFocusProjection: (projection?: FocusProjection) => boolean,
  software = false,
  lowPower = detectLowPowerDevice(),
): GraphViewport {
  const segments = lowPower ? 6 : 12;
  const starCount = lowPower ? 120 : 360;
  const baseMaxLabels = lowPower ? 12 : 24;
  let effectiveMaxLabels = baseMaxLabels;
  let degraded = false;
  let slowFrames = 0;
  let paused = false;

  let canvas = document.createElement("canvas");
  const dpr = lowPower ? 1 : Math.min(window.devicePixelRatio || 1, 1.5);
  const options = { alpha: false, antialias: true } as const;
  let renderer: Renderer | undefined;
  if (!software) {
    try {
      const webgl = canvas.getContext("webgl2", options) ? 2 : canvas.getContext("webgl", options) ? 1 : 0;
      if (webgl) {
        const candidate = new Renderer({ ...options, canvas, webgl, dpr });
        if (candidate.createVertexArray && candidate.vertexAttribDivisor) renderer = candidate;
        else candidate.gl.getExtension("WEBGL_lose_context")?.loseContext();
      }
    } catch {
      /* Try the software renderer if GPU initialization fails. */
    }
  }
  const gl = renderer?.gl;
  gl?.clearColor(0.023, 0.035, 0.075, 1);
  if (!renderer) canvas = document.createElement("canvas");
  const context = renderer ? undefined : (canvas.getContext("2d") ?? undefined);
  if (!renderer && !context) throw new Error("Neither WebGL nor Canvas 2D could be initialized.");
  const backend = renderer ? (renderer.isWebgl2 ? "WebGL2" : "WebGL") : "Canvas";
  canvas.setAttribute("aria-hidden", "true");
  canvas.style.touchAction = "none";
  const labels = document.createElement("div");
  labels.className = "pointer-events-none absolute inset-0 overflow-hidden";
  labels.setAttribute("aria-hidden", "true");
  host.append(canvas, labels);

  const scene = new Transform();
  // OGL Camera only uses matrices and can run without a GPU context.
  const camera = new Camera(gl!, { fov: 48, near: 0.05, far: 3000 });
  camera.position.set(3, 2, 12);
  const target = new Vec3();
  const reduced = window.matchMedia("(prefers-reduced-motion: reduce)");
  function orbit() {
    return new Orbit(camera, {
      element: canvas,
      target,
      ease: reduced.matches ? 1 : 0.25,
      inertia: reduced.matches ? 0 : 0.65,
      rotateSpeed: 0.75,
      panSpeed: 0.55,
      zoomSpeed: 1.7,
      minDistance: 0.8,
      maxDistance: 1500,
      minPolarAngle: 0.01,
      maxPolarAngle: Math.PI - 0.01,
    });
  }
  let controls = orbit();

  const uniforms = {
    uHeight: { value: 1 },
    uMaxPoint: { value: gl ? gl.getParameter(gl.ALIASED_POINT_SIZE_RANGE)[1] : 2048 },
    uTime: { value: 0 },
    uMotion: { value: 0 },
  };
  const programs = gl
    ? {
        node: new Program(gl, {
          vertex: nodeVertex,
          fragment: nodeFragment,
          uniforms: { ...uniforms, uHalo: { value: 0 } },
          transparent: true,
          depthWrite: true,
        }),
        halo: new Program(gl, {
          vertex: nodeVertex,
          fragment: nodeFragment,
          uniforms: { ...uniforms, uHalo: { value: 1 } },
          transparent: true,
          depthWrite: false,
        }),
        edge: new Program(gl, {
          vertex: edgeVertex,
          fragment: edgeFragment,
          uniforms,
          transparent: true,
          depthWrite: false,
          cullFace: false,
        }),
        star: new Program(gl, {
          vertex: starVertex,
          fragment: starFragment,
          uniforms: { uDpr: { value: dpr } },
          transparent: true,
          depthWrite: false,
        }),
      }
    : undefined;

  // A faint background of distant points supplies parallax while orbiting.
  const stars = new Float32Array(starCount * 3);
  const starSizes = new Float32Array(starCount);
  const golden = Math.PI * (3 - Math.sqrt(5));
  for (let i = 0; i < starSizes.length; i++) {
    const y = 1 - ((i + 0.5) * 2) / starSizes.length;
    const ring = Math.sqrt(1 - y * y);
    const angle = i * golden;
    const radius = 55 + (i % 7) * 9;
    stars.set([Math.cos(angle) * ring * radius, y * radius, Math.sin(angle) * ring * radius], i * 3);
    starSizes[i] = 1 + (i % 3) * 0.5;
  }
  const starsGeometry = gl
    ? new Geometry(gl, { position: { size: 3, data: stars }, aSize: { size: 1, data: starSizes } })
    : undefined;
  if (gl && starsGeometry && programs) {
    const starMesh = new Mesh(gl, {
      geometry: starsGeometry,
      program: programs.star,
      mode: gl.POINTS,
      frustumCulled: false,
    });
    starMesh.setParent(scene);
  }

  let graph: KnowledgeGraph | undefined;
  let focusedKey: string | undefined;
  let selected: string | undefined;
  let activePlayback: PlaybackVisualSignal | undefined;
  let lastPlaybackStepId: number | undefined;
  let pulseNodeKey: string | undefined;
  let pulseStarted = 0;
  let pulseTone = "sky";
  const nodes = new Map<string, NodeVisual>();
  let edges: EdgeVisual[] = [];
  let geometry: { nodes: Geometry; edges: Geometry; arrows: Geometry } | undefined;
  let meshes: Mesh[] = [];
  let flight: Flight | undefined;
  let frame = 0;
  let width = 1;
  let height = 1;
  let lastFrame = performance.now();
  let activeUntil = 0;
  let geometryUntil = 0;
  let syncGeometry = true;
  let disposed = false;
  const projected = new Vec3();
  const viewPosition = new Vec3();
  const edgeLabel = document.createElement("span");
  edgeLabel.className = "absolute rounded border border-amber-500/40 bg-slate-950/90 px-2 py-1 text-xs text-amber-200";
  edgeLabel.style.visibility = "hidden";
  const playbackPill = document.createElement("span");
  playbackPill.className =
    "absolute z-10 max-w-64 truncate rounded-full border px-2.5 py-0.5 text-[11px] font-semibold shadow-lg backdrop-blur-sm";
  playbackPill.style.visibility = "hidden";
  labels.append(edgeLabel, playbackPill);
  const labelPool: HTMLSpanElement[] = Array.from({ length: baseMaxLabels }, () => {
    const el = document.createElement("span");
    el.style.visibility = "hidden";
    el.className =
      "absolute max-w-44 truncate rounded border border-slate-700/60 bg-slate-950/85 px-2 py-1 text-[11px] text-slate-200";
    labels.append(el);
    return el;
  });

  function wake(duration = 0) {
    if (paused) return;
    if (!reduced.matches && !degraded) activeUntil = Math.max(activeUntil, performance.now() + duration);
    if (!disposed && !document.hidden && !frame) frame = requestAnimationFrame(draw);
  }
  function setPaused(nextPaused: boolean) {
    if (paused === nextPaused) return;
    paused = nextPaused;
    if (paused) {
      if (frame) {
        cancelAnimationFrame(frame);
        frame = 0;
      }
    } else {
      wake(300);
    }
  }
  function destroyBatches() {
    for (const mesh of meshes) mesh.setParent(null);
    meshes = [];
    if (geometry) Object.values(geometry).forEach((batch) => batch.remove());
    geometry = undefined;
  }
  function attribute(count: number, size: number): AttributeMap[string] {
    return { size, data: new Float32Array(count * size), usage: gl?.DYNAMIC_DRAW };
  }
  function buildBatches() {
    destroyBatches();
    if (!gl || !programs) return;
    const nodeCount = nodes.size;
    const edgeAttributes = (count: number): AttributeMap => ({
      position: attribute(count, 3),
      aColor: attribute(count, 3),
      aOpacity: attribute(count, 1),
      aAlong: attribute(count, 1),
      aDashed: attribute(count, 1),
      aFlow: attribute(count, 1),
    });
    geometry = {
      nodes: new Geometry(gl, {
        position: attribute(nodeCount, 3),
        aColor: attribute(nodeCount, 3),
        aRadius: attribute(nodeCount, 1),
        aOpacity: attribute(nodeCount, 1),
        aFocus: attribute(nodeCount, 1),
        aAlert: attribute(nodeCount, 1),
      }),
      edges: new Geometry(gl, edgeAttributes(edges.length * segments * 2)),
      arrows: new Geometry(gl, edgeAttributes(edges.length * 6)),
    };
    for (const [batch, program, mode] of [
      [geometry.edges, programs.edge, gl.LINES],
      [geometry.arrows, programs.edge, gl.TRIANGLES],
      [geometry.nodes, programs.node, gl.POINTS],
      [geometry.nodes, programs.halo, gl.POINTS],
    ] as const) {
      const mesh = new Mesh(gl, { geometry: batch, program, mode, frustumCulled: false });
      mesh.setParent(scene);
      meshes.push(mesh);
    }
  }
  function write(batch: Geometry, key: string, index: number, values: number[]) {
    const attribute = batch.attributes[key];
    (attribute.data as Float32Array).set(values, index * attribute.size!);
    attribute.needsUpdate = true;
  }
  function syncBatches(now: number, dt: number) {
    if (!graph) return;
    let index = 0;
    const pulseT =
      pulseNodeKey && !reduced.matches ? clamp((now - pulseStarted) / pulseDuration, 0, 1) : 1;
    for (const [key, node] of nodes) {
      const t = reduced.matches ? 1 : clamp((now - node.born) / revealDuration, 0, 1);
      node.position.copy(node.origin).lerp(node.destination, 1 - (1 - t) ** 3);
      const opacity = !focusedKey || node.focus || node.near || node.visited ? 1 : 0.65;
      const baseRadius = node.focus ? 0.38 : node.near ? 0.23 : 0.19;
      const pulseBoost = pulseNodeKey === key && pulseT < 1 ? 0.14 * Math.sin(pulseT * Math.PI) : 0;
      const radius = baseRadius + pulseBoost;
      const ease = reduced.matches ? 1 : 1 - Math.exp(-dt / 100);
      node.opacity += (opacity * smooth(t) - node.opacity) * ease;
      node.radius += (radius - node.radius) * ease;
      if (geometry) {
        write(geometry.nodes, "position", index, node.position);
        write(geometry.nodes, "aColor", index, rgb(colors[graph.nodes.get(key)!.kind] ?? 0x94a3b8));
        write(geometry.nodes, "aRadius", index, [node.radius]);
        write(geometry.nodes, "aOpacity", index, [node.opacity]);
        write(geometry.nodes, "aFocus", index, [node.focus ? 1 : 0]);
        write(geometry.nodes, "aAlert", index, [node.alert]);
        index++;
      }
    }

    let lineIndex = 0;
    let arrowIndex = 0;
    for (const edge of edges) {
      const { subject, object } = edge;
      const start = subject.position;
      const end = object.position;
      const direction = end.clone().sub(start);
      const normal = direction
        .clone()
        .cross(Math.abs(direction.z) > direction.len() * 0.95 ? new Vec3(0, 1, 0) : new Vec3(0, 0, 1))
        .normalize();
      const center = start.clone().lerp(end, 0.5).add(normal.clone().multiply(edge.offset));
      for (let i = 0; i <= segments; i++) {
        const t = i / segments;
        edge.points[i]
          .copy(start)
          .multiply((1 - t) ** 2)
          .add(center.clone().multiply(2 * (1 - t) * t))
          .add(end.clone().multiply(t * t));
      }
      if (!geometry) continue;
      const opacity = edge.opacity * Math.min(subject.opacity, object.opacity);
      const color = rgb(edge.color);
      for (let s = 0; s < segments; s++) {
        for (const i of [s, s + 1]) {
          write(geometry.edges, "position", lineIndex, edge.points[i]);
          write(geometry.edges, "aColor", lineIndex, color);
          write(geometry.edges, "aOpacity", lineIndex, [opacity]);
          write(geometry.edges, "aAlong", lineIndex, [i / segments]);
          write(geometry.edges, "aDashed", lineIndex, [Number(edge.dashed)]);
          write(geometry.edges, "aFlow", lineIndex, [edge.flow]);
          lineIndex++;
        }
      }
      const tip = edge.points[segments - 2];
      const tangent = tip
        .clone()
        .sub(edge.points[segments - 3])
        .normalize();
      const base = tip.clone().sub(tangent.clone().multiply(0.22));
      const side = normal.clone().multiply(0.085);
      const up = tangent.clone().cross(normal).normalize().multiply(0.085);
      for (const point of [
        tip,
        base.clone().add(side),
        base.clone().sub(side),
        tip,
        base.clone().add(up),
        base.clone().sub(up),
      ]) {
        write(geometry.arrows, "position", arrowIndex, point);
        write(geometry.arrows, "aColor", arrowIndex, color);
        write(geometry.arrows, "aOpacity", arrowIndex, [opacity]);
        write(geometry.arrows, "aAlong", arrowIndex, [0.8]);
        write(geometry.arrows, "aDashed", arrowIndex, [0]);
        write(geometry.arrows, "aFlow", arrowIndex, [edge.flow]);
        arrowIndex++;
      }
    }
  }

  function fly(destination: Vec3, distance: number, arcSize = 0) {
    const direction = camera.position.clone().sub(target).normalize();
    const eye = destination.clone().add(direction.clone().multiply(distance));
    if (reduced.matches) {
      target.copy(destination);
      camera.position.copy(eye);
      camera.lookAt(target);
      controls.remove();
      controls = orbit();
      flight = undefined;
      wake();
      return;
    }
    const travel = destination.distance(target);
    const arc = destination
      .clone()
      .sub(target)
      .cross(direction)
      .normalize()
      .multiply(Math.min(1.6, travel * arcSize));
    const duration = clamp(560 + travel * 38, 560, 920);
    flight = {
      from: target.clone(),
      target: destination,
      fromEye: camera.position.clone(),
      eye,
      arc,
      started: performance.now(),
      duration,
    };
    wake(duration + 400);
  }
  function cameraAction(action: CameraAction) {
    if (!graph?.nodes.size) return;
    const current = graph.nodes.get(activeNode(graph));
    const distance = camera.position.distance(target);
    if (action === "focus" && current) fly(vector(current.position), 7.4, 0.2);
    if (action === "in") fly(target.clone(), Math.max(0.8, distance * 0.72));
    if (action === "out") fly(target.clone(), Math.min(1500, distance * 1.4));
    if (action === "fit") {
      const positions = [...graph.nodes.values()].map((node) => vector(node.position));
      const center = new Vec3();
      for (const position of positions) center.add(position);
      center.divide(positions.length);
      const radius = Math.max(...positions.map((position) => position.distance(center)));
      const halfFov = (camera.fov * Math.PI) / 360;
      const angle = Math.min(halfFov, Math.atan(Math.tan(halfFov) * camera.aspect));
      fly(center, Math.max(5, (radius + 0.8) / Math.sin(angle)));
    }
  }

  function update(
    next: KnowledgeGraph,
    selectedEdge: string | undefined,
    playback?: PlaybackVisualSignal,
  ) {
    const now = performance.now();
    const focused = activeNode(next);
    const previousFocus = focusedKey;
    const isNewPlaybackStep = Boolean(playback && playback.stepId !== lastPlaybackStepId);
    activePlayback = playback;
    if (playback) {
      if (isNewPlaybackStep) {
        lastPlaybackStepId = playback.stepId;
        pulseNodeKey = playback.activeKey;
        pulseStarted = now;
        pulseTone = playback.tone;
      }
    } else {
      lastPlaybackStepId = undefined;
      pulseNodeKey = undefined;
      pulseStarted = 0;
    }
    const nearby = new Set(adjacentEdges(next, focused).map(({ neighbor }) => neighbor));
    const visited = new Set(next.trail.map(({ node }) => node));
    const focusPosition = next.nodes.get(focused)?.position;
    const existingNodeCount = nodes.size;
    let added = 0;
    for (const [key, record] of next.nodes) {
      const destination = vector(record.position);
      if (!nodes.has(key)) {
        let origin: Vec3 | undefined;
        if (playback?.parentKey && key === playback.activeKey && nodes.has(playback.parentKey)) {
          origin = nodes.get(playback.parentKey)!.position.clone();
        }
        if (!origin) {
          for (const edge of next.edges.values()) {
            const subject = graphKey(edge.subject);
            const object = graphKey(edge.object);
            if (subject === key && nodes.has(object)) {
              origin = nodes.get(object)!.position.clone();
              break;
            }
            if (object === key && nodes.has(subject)) {
              origin = nodes.get(subject)!.position.clone();
              break;
            }
          }
        }
        if (!origin) {
          origin = nodes.size && key !== focused && focusPosition ? vector(focusPosition) : destination.clone();
        }
        nodes.set(key, {
          origin,
          position: origin.clone(),
          destination,
          born: now + Math.min(added++ * 32, 220),
          radius: 0.14,
          opacity: 0,
          focus: false,
          near: false,
          visited: false,
          alert: 0,
          labelText: record.name,
          labelClass:
            "absolute max-w-44 truncate rounded border border-slate-700/60 bg-slate-950/85 px-2 py-1 text-[11px] text-slate-200",
          screen: new Vec3(),
          screenRadius: 0,
        });
      }
      const node = nodes.get(key)!;
      const alert =
        record.kind === "board_ticket" && (record.pendingFeedbackCount ?? 0) > 0
          ? 2
          : record.kind === "board_ticket" && (record.planVersion ?? 0) > 1
            ? 1
            : 0;
      node.focus = key === focused;
      node.near = nearby.has(key);
      node.visited = visited.has(key);
      node.alert = alert;
      node.labelText =
        record.kind === "board_ticket" && alert === 2
          ? `${record.name} · feedback`
          : record.kind === "board_ticket" && alert === 1
            ? `${record.name} · v${record.planVersion}`
            : record.name;
      node.labelClass = `absolute max-w-44 truncate rounded border px-2 py-1 text-[11px] ${
        node.focus
          ? "border-sky-300 bg-sky-100 font-semibold text-slate-950"
          : alert === 2
            ? "border-orange-400/80 bg-slate-950/90 text-orange-200"
            : alert === 1
              ? "border-amber-400/70 bg-slate-950/90 text-amber-200"
              : "border-slate-700/60 bg-slate-950/85 text-slate-200"
      }`;
    }
    for (const [key] of nodes) {
      if (!next.nodes.has(key)) {
        nodes.delete(key);
      }
    }

    const path = new Map<string, number>();
    next.trail.forEach((step, index) => {
      if (!step.edge) return;
      const relation = next.edges.get(step.edge)!;
      path.set(step.edge, graphKey(relation.subject) === next.trail[index - 1].node ? 1 : -1);
    });
    const parallels = new Map<string, string[]>();
    for (const [key, edge] of next.edges) {
      const pair = [graphKey(edge.subject), graphKey(edge.object)].sort().join("|");
      const related = parallels.get(pair) ?? [];
      related.push(key);
      parallels.set(pair, related);
    }
    const previousEdges = new Map(edges.map((edge) => [edge.key, edge]));
    const existingEdgeCount = edges.length;
    edges = [...next.edges].map(([key, edge]) => {
      const from = graphKey(edge.subject);
      const to = graphKey(edge.object);
      const parallel = parallels.get([from, to].sort().join("|"))!;
      const highlighted = path.has(key) || selectedEdge === key;
      const near = from === focused || to === focused;
      const inferred = edge.epistemicStatus === "inferred";
      return {
        key,
        subject: nodes.get(from)!,
        object: nodes.get(to)!,
        offset: (parallel.indexOf(key) - (parallel.length - 1) / 2) * 0.55 * (from < to ? 1 : -1),
        color: highlighted ? 0xfacc70 : inferred ? 0xc084fc : 0x7297c3,
        opacity: highlighted ? 1 : !focused || near ? 0.82 : 0.48,
        dashed: inferred,
        flow: path.get(key) ?? (selectedEdge === key ? 1 : 0),
        points: previousEdges.get(key)?.points ?? Array.from({ length: segments + 1 }, () => new Vec3()),
      };
    });
    graph = next;
    focusedKey = focused;
    selected = selectedEdge;
    if (!geometry || nodes.size !== existingNodeCount || edges.length !== existingEdgeCount) buildBatches();
    syncGeometry = true;
    geometryUntil = Math.max(
      now + (added ? Math.min(added * 32, 220) + revealDuration + 280 : 380),
      isNewPlaybackStep ? now + pulseDuration + 120 : 0,
    );
    if (playback && isNewPlaybackStep && (playback.createdNow || (focused && focused !== previousFocus))) {
      const positions = [...next.nodes.values()].map((item) => vector(item.position));
      if (positions.length) {
        const center = new Vec3();
        for (const position of positions) center.add(position);
        center.divide(positions.length);
        const radius = Math.max(...positions.map((position) => position.distance(center)));
        const activeRecord = next.nodes.get(playback.activeKey) ?? next.nodes.get(focused);
        const blendedTarget = activeRecord
          ? center.clone().lerp(vector(activeRecord.position), 0.35)
          : center.clone();
        // Shift target downward slightly so the growing branch frames above the bottom playback HUD.
        blendedTarget.y -= Math.max(0.6, radius * 0.28);
        const halfFov = (camera.fov * Math.PI) / 360;
        const angle = Math.min(halfFov, Math.atan(Math.tan(halfFov) * camera.aspect));
        fly(blendedTarget, Math.max(8.5, (radius + 1.4) / Math.sin(angle)), 0.12);
      }
    } else if (!playback && focused && focused !== previousFocus) {
      cameraAction("focus");
    }
    wake(Math.max(revealDuration + 700, isNewPlaybackStep ? pulseDuration + 200 : 0));
  }

  function project(position: Vec3, screen: Vec3) {
    camera.project(screen.copy(position));
    screen.x = ((screen.x + 1) * width) / 2;
    screen.y = ((1 - screen.y) * height) / 2;
    return screen.z >= -1 && screen.z <= 1;
  }
  function drawLabels() {
    const occupied: Array<{ l: number; r: number; t: number; b: number }> = [];
    const sorted = [...nodes.values()].sort(
      (a, b) =>
        Number(b.focus) - Number(a.focus) ||
        Number(b.near) - Number(a.near) ||
        Number(b.visited) - Number(a.visited) ||
        Number(b.alert) - Number(a.alert) ||
        a.screen.z - b.screen.z,
    );
    const focus = focusedKey ? nodes.get(focusedKey) : undefined;
    const visibleFocus =
      focus &&
      project(focus.position, focus.screen) &&
      focus.screen.x >= 0 &&
      focus.screen.x <= width &&
      focus.screen.y >= 0 &&
      focus.screen.y <= height;
    if (focus) {
      viewPosition.copy(focus.position).applyMatrix4(camera.viewMatrix);
      focus.screenRadius = Math.min(
        (uniforms.uMaxPoint.value / dpr) * 0.28,
        (focus.radius * height * camera.projectionMatrix[5]) / Math.max(0.1, -2 * viewPosition.z),
      );
    }
    const popupVisible = onFocusProjection(
      visibleFocus && focus
        ? {
            x: focus.screen.x,
            y: focus.screen.y,
            radius: focus.screenRadius,
            width,
            height,
          }
        : undefined,
    );

    let poolIndex = 0;
    for (const node of sorted) {
      const visible = node === focus ? Boolean(visibleFocus) : project(node.position, node.screen);
      if (node !== focus) {
        viewPosition.copy(node.position).applyMatrix4(camera.viewMatrix);
        node.screenRadius = Math.min(
          (uniforms.uMaxPoint.value / dpr) * 0.28,
          (node.radius * height * camera.projectionMatrix[5]) / Math.max(0.1, -2 * viewPosition.z),
        );
      }
      if (!visible || poolIndex >= effectiveMaxLabels || node.opacity <= 0.1) continue;
      if (node === focus && popupVisible) continue;
      if (focusedKey && !node.focus && !node.near && !node.visited && node.alert === 0) continue;
      if (node.screen.x < -48 || node.screen.x > width + 48 || node.screen.y < -48 || node.screen.y > height + 48) {
        continue;
      }
      const el = labelPool[poolIndex];
      if (!el) continue;
      if (el.textContent !== node.labelText) el.textContent = node.labelText;
      if (el.className !== node.labelClass) el.className = node.labelClass;
      el.style.visibility = "visible";
      const labelWidth = el.offsetWidth;
      const labelHeight = el.offsetHeight;
      const x = node.screen.x - labelWidth / 2;
      const y = node.screen.y + node.screenRadius + 6;
      const bounds = { l: x, r: x + labelWidth, t: y, b: y + labelHeight };
      if (
        !node.focus &&
        occupied.some((other) => bounds.l < other.r && bounds.r > other.l && bounds.t < other.b && bounds.b > other.t)
      ) {
        el.style.visibility = "hidden";
        continue;
      }
      occupied.push(bounds);
      el.style.transform = `translate3d(${Math.round(x)}px,${Math.round(y)}px,0)`;
      poolIndex += 1;
    }
    for (let i = poolIndex; i < labelPool.length; i += 1) {
      labelPool[i].style.visibility = "hidden";
    }
    const edge = edges.find((edge) => edge.key === selected);
    if (edge && graph && project(edge.points[Math.floor(segments / 2)], projected)) {
      edgeLabel.style.visibility = "visible";
      edgeLabel.textContent = graph.edges.get(edge.key)!.predicate.replaceAll("_", " ");
      edgeLabel.style.transform = `translate3d(${Math.round(projected.x - edgeLabel.offsetWidth / 2)}px,${Math.round(projected.y - edgeLabel.offsetHeight)}px,0)`;
    } else edgeLabel.style.visibility = "hidden";

    if (activePlayback && focus && visibleFocus) {
      const toneClass = playbackPillClasses[activePlayback.tone] ?? playbackPillClasses.sky;
      const nextClass = `absolute z-10 max-w-64 truncate rounded-full border px-2.5 py-0.5 text-[11px] font-semibold shadow-lg backdrop-blur-sm ${toneClass}`;
      if (playbackPill.className !== nextClass) playbackPill.className = nextClass;
      if (playbackPill.textContent !== activePlayback.label) playbackPill.textContent = activePlayback.label;
      playbackPill.style.visibility = "visible";
      const pillWidth = playbackPill.offsetWidth;
      const pillHeight = playbackPill.offsetHeight;
      const pillX = clamp(focus.screen.x - pillWidth / 2, 8, Math.max(8, width - pillWidth - 8));
      const pillY = clamp(focus.screen.y - focus.screenRadius - pillHeight - 12, 8, Math.max(8, height - pillHeight - 8));
      playbackPill.style.transform = `translate3d(${Math.round(pillX)}px,${Math.round(pillY)}px,0)`;
    } else {
      playbackPill.style.visibility = "hidden";
    }
  }

  function drawCanvas(ctx: CanvasRenderingContext2D) {
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = "#060913";
    ctx.fillRect(0, 0, width, height);
    const p = new Vec3();
    const q = new Vec3();
    for (let i = 0; i < starSizes.length; i++) {
      if (!project(p.fromArray(stars, i * 3), q)) continue;
      ctx.fillStyle = "rgba(145, 173, 222, 0.24)";
      ctx.fillRect(q.x, q.y, starSizes[i], starSizes[i]);
    }
    const hex = (color: number) => "#" + color.toString(16).padStart(6, "0");
    for (const edge of edges) {
      ctx.globalAlpha = edge.opacity * Math.min(edge.subject.opacity, edge.object.opacity);
      ctx.strokeStyle = hex(edge.color);
      ctx.lineWidth = edge.flow ? 1.5 : 1;
      ctx.setLineDash(edge.dashed ? [5, 4] : []);
      ctx.beginPath();
      let started = false;
      for (const point of edge.points) {
        if (!project(point, p)) {
          started = false;
          continue;
        }
        if (started) ctx.lineTo(p.x, p.y);
        else ctx.moveTo(p.x, p.y);
        started = true;
      }
      ctx.stroke();
      ctx.setLineDash([]);
      if (project(edge.points[segments - 2], p) && project(edge.points[segments - 3], q)) {
        const angle = Math.atan2(p.y - q.y, p.x - q.x);
        ctx.fillStyle = hex(edge.color);
        ctx.beginPath();
        ctx.moveTo(p.x, p.y);
        ctx.lineTo(p.x - 7 * Math.cos(angle - 0.42), p.y - 7 * Math.sin(angle - 0.42));
        ctx.lineTo(p.x - 7 * Math.cos(angle + 0.42), p.y - 7 * Math.sin(angle + 0.42));
        ctx.closePath();
        ctx.fill();
      }
    }
    const flatNodes = lowPower || nodes.size > 120;
    for (const [key, node] of [...nodes].sort(([, a], [, b]) => b.screen.z - a.screen.z)) {
      const { x, y, z } = node.screen;
      if (z < -1 || z > 1 || !Number.isFinite(x + y)) continue;
      if (x < -48 || x > width + 48 || y < -48 || y > height + 48) continue;
      const radius = Math.max(2, node.screenRadius);
      const color = hex(colors[graph!.nodes.get(key)!.kind] ?? 0x94a3b8);
      ctx.globalAlpha = node.opacity;
      if (flatNodes) {
        ctx.fillStyle = color;
      } else {
        const gradient = ctx.createRadialGradient(x - radius * 0.3, y - radius * 0.35, 0, x, y, radius);
        gradient.addColorStop(0, "#e2e8f0");
        gradient.addColorStop(0.3, color);
        gradient.addColorStop(1, "#101827");
        ctx.fillStyle = gradient;
      }
      ctx.beginPath();
      ctx.arc(x, y, radius, 0, 2 * Math.PI);
      ctx.fill();
      if (node.alert > 0) {
        ctx.strokeStyle = node.alert > 1 ? "#fb923c" : "#fbbf24";
        ctx.lineWidth = node.alert > 1 ? 2.25 : 1.75;
        ctx.beginPath();
        ctx.arc(x, y, radius + 3.5, 0, 2 * Math.PI);
        ctx.stroke();
      }
      if (node.focus) {
        ctx.strokeStyle = color;
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.arc(x, y, radius + (node.alert > 0 ? 7 : 4), 0, 2 * Math.PI);
        ctx.stroke();
      }
      if (pulseNodeKey === key && !reduced.matches) {
        const pulseT = (performance.now() - pulseStarted) / pulseDuration;
        if (pulseT > 0 && pulseT < 1) {
          ctx.globalAlpha = (1 - pulseT) * 0.85;
          ctx.strokeStyle = pulseToneHex[pulseTone] ?? pulseToneHex.sky;
          ctx.lineWidth = 2.5;
          ctx.beginPath();
          ctx.arc(x, y, radius + 4 + pulseT * 28, 0, 2 * Math.PI);
          ctx.stroke();
          ctx.globalAlpha = node.opacity;
        }
      }
    }
    ctx.globalAlpha = 1;
  }

  function draw(now: number) {
    frame = 0;
    if (disposed || document.hidden || paused) return;
    const frameStarted = performance.now();
    const dt = clamp(now - lastFrame, 16, 100);
    lastFrame = now;
    if (flight) {
      const t = reduced.matches ? 1 : clamp((now - flight.started) / flight.duration, 0, 1);
      const eased = smooth(t);
      target.copy(flight.from).lerp(flight.target, eased);
      camera.position
        .copy(flight.fromEye)
        .lerp(flight.eye, eased)
        .add(flight.arc.clone().multiply(Math.sin(t * Math.PI)));
      camera.lookAt(target);
      if (t >= 1) {
        flight = undefined;
        controls.remove();
        controls = orbit();
      }
    } else controls.update();
    uniforms.uTime.value = now / 1000;
    uniforms.uMotion.value = reduced.matches || degraded ? 0 : 1;
    if (syncGeometry) {
      const settled = reduced.matches || now >= geometryUntil;
      syncBatches(now, settled ? Infinity : dt);
      syncGeometry = !settled;
    }
    if (renderer) renderer.render({ scene, camera, sort: false, frustumCull: false });
    else camera.updateMatrixWorld();
    drawLabels();
    if (context) drawCanvas(context);
    if (!degraded) {
      const frameCost = performance.now() - frameStarted;
      if (frameCost > 50) {
        slowFrames += 1;
        if (slowFrames >= 4) {
          degraded = true;
          effectiveMaxLabels = Math.max(6, Math.floor(baseMaxLabels / 2));
        }
      } else {
        slowFrames = 0;
      }
    }
    if (flight || (!reduced.matches && !degraded && now < activeUntil)) wake();
  }

  function resize() {
    width = Math.max(1, host.clientWidth);
    height = Math.max(1, host.clientHeight);
    if (renderer) renderer.setSize(width, height);
    else {
      canvas.width = Math.round(width * dpr);
      canvas.height = Math.round(height * dpr);
      canvas.style.width = width + "px";
      canvas.style.height = height + "px";
    }
    uniforms.uHeight.value = height * dpr;
    camera.perspective({ aspect: width / height });
    wake();
  }
  const observer = new ResizeObserver(resize);
  observer.observe(host);
  resize();
  let press: { x: number; y: number; id: number } | undefined;
  const pointers = new Set<number>();
  function interrupt() {
    if (flight) {
      flight = undefined;
      controls.remove();
      controls = orbit();
    }
    wake(850);
  }
  function pointerDown(event: PointerEvent) {
    interrupt();
    pointers.add(event.pointerId);
    press =
      event.button === 0 && pointers.size === 1
        ? { x: event.clientX, y: event.clientY, id: event.pointerId }
        : undefined;
  }
  function pointerMove(event: PointerEvent) {
    if (!pointers.has(event.pointerId)) return;
    wake(850);
    if (press && Math.hypot(event.clientX - press.x, event.clientY - press.y) > 5) press = undefined;
  }
  function pointerUp(event: PointerEvent) {
    const start = press;
    press = undefined;
    if (!start || start.id !== event.pointerId || Math.hypot(start.x - event.clientX, start.y - event.clientY) > 5)
      return;
    const rect = canvas.getBoundingClientRect();
    const x = event.clientX - rect.left;
    const y = event.clientY - rect.top;
    const hit = [...nodes]
      .filter(
        ([, node]) =>
          node.screen.z >= -1 &&
          node.screen.z <= 1 &&
          node.opacity > 0.1 &&
          Math.hypot(x - node.screen.x, y - node.screen.y) <= Math.max(9, node.screenRadius),
      )
      .sort(([, a], [, b]) => a.screen.z - b.screen.z)[0];
    if (hit) {
      onNode(hit[0]);
      return;
    }
    let closest: string | undefined;
    let threshold = 7;
    for (const edge of edges) {
      const a = new Vec3();
      const b = new Vec3();
      for (let i = 0; i < segments; i++) {
        if (!project(edge.points[i], a) || !project(edge.points[i + 1], b)) continue;
        const distance = pointToSegment(x, y, a, b);
        if (distance < threshold) {
          threshold = distance;
          closest = edge.key;
        }
      }
    }
    if (closest) onEdge(closest);
  }
  const motionChanged = () => {
    controls.remove();
    controls = orbit();
    syncGeometry = true;
    wake();
  };
  const visible = () => wake();
  const contextLost = (event: Event) => {
    event.preventDefault();
    onUnavailable("The WebGL context was lost. Retry 3D to recreate the renderer.");
  };
  canvas.addEventListener("pointerdown", pointerDown, true);
  canvas.addEventListener("pointerup", pointerUp);
  const endInteraction = (event: PointerEvent) => {
    pointers.delete(event.pointerId);
    if (press?.id === event.pointerId) press = undefined;
  };
  window.addEventListener("pointercancel", endInteraction);
  window.addEventListener("pointerup", endInteraction);
  window.addEventListener("pointermove", pointerMove);
  canvas.addEventListener("wheel", interrupt, { capture: true, passive: true });
  canvas.addEventListener("webglcontextlost", contextLost);
  reduced.addEventListener("change", motionChanged);
  document.addEventListener("visibilitychange", visible);

  return {
    backend,
    lowPower,
    update,
    cameraAction,
    setPaused,
    dispose() {
      disposed = true;
      cancelAnimationFrame(frame);
      observer.disconnect();
      controls.remove();
      canvas.removeEventListener("pointerdown", pointerDown, true);
      canvas.removeEventListener("pointerup", pointerUp);
      window.removeEventListener("pointercancel", endInteraction);
      window.removeEventListener("pointerup", endInteraction);
      window.removeEventListener("pointermove", pointerMove);
      canvas.removeEventListener("wheel", interrupt, true);
      canvas.removeEventListener("webglcontextlost", contextLost);
      reduced.removeEventListener("change", motionChanged);
      document.removeEventListener("visibilitychange", visible);
      destroyBatches();
      starsGeometry?.remove();
      if (programs) Object.values(programs).forEach((program) => program.remove());
      gl?.getExtension("WEBGL_lose_context")?.loseContext();
      canvas.remove();
      labels.remove();
    },
  };
}
