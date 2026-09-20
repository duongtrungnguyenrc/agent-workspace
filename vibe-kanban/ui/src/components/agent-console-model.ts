import type { TicketDetail } from "../types/kanban";
import type { GatewayHistory, GatewayRunEvent } from "../types/gateway";

const INACTIVE = new Set([
  "completed",
  "failed",
  "cancelled",
  "interrupted",
  "orphaned",
]);
// The composer renders these, and the notice strip would only repeat itself.
const SILENT_EVENTS = new Set([
  "input.requested",
  "input.cancelled",
  "input.answered",
  "usage.updated",
  "runtime.terminal",
  "run.status",
]);
const NOTICE_LABELS: Record<string, string> = {
  "route.selected": "Route",
  "runtime.backend": "Runtime",
  "runtime.resume": "Session",
  "runtime.context": "Context",
  "run.triage": "Diagnosis",
  "run.retry": "Retry",
};

export function activeConsoleRun(history: GatewayHistory | null) {
  return history
    ? [...history.runs]
        .reverse()
        .find((run) => run.session && !INACTIVE.has(run.status))
    : undefined;
}

export function resumableConsoleRun(history: GatewayHistory | null) {
  return history
    ? [...history.runs].reverse().find((run) => run.session)
    : undefined;
}

export function consoleRunAction(status: string) {
  if (["interrupted", "orphaned"].includes(status)) return "resume";
  if (["completed", "failed", "cancelled"].includes(status)) return "retry";
  return null;
}

export function buildTicketAgentPrompt(
  ticket: TicketDetail | null,
  prompt: string,
  includeContext: boolean,
) {
  if (!ticket || !includeContext) return prompt;
  return [
    `Work on VK-${ticket.id}: ${ticket.title}`,
    ticket.specification ? `Specification:\n${ticket.specification}` : "",
    ticket.execution_plan
      ? `Approved execution plan:\n${ticket.execution_plan}`
      : "",
    ticket.open_questions ? `Open questions:\n${ticket.open_questions}` : "",
    `User request:\n${prompt}`,
  ]
    .filter(Boolean)
    .join("\n\n");
}

/** The raw event list, kept for anyone who wants to inspect a run rather than read it. */
export function consoleTimeline(history: GatewayHistory | null) {
  if (!history) return [];
  return [
    ...history.messages.map((message) => ({
      id: `message-${message.id}`,
      at: message.createdAt,
      label: message.role,
      payload: { content: message.content },
      runId: message.runId,
    })),
    ...history.runs.flatMap((run) =>
      run.events.map((event) => ({
        id: `event-${event.runId}-${event.sequence}`,
        at: event.createdAt,
        label: event.type,
        payload: event.payload,
        runId: event.runId,
      })),
    ),
  ].sort((a, b) => a.at.localeCompare(b.at));
}

export type TranscriptItem =
  | { kind: "user"; id: string; at: string; runId: string | null; text: string }
  | {
      kind: "assistant";
      id: string;
      at: string;
      runId: string | null;
      text: string;
      streaming: boolean;
    }
  | {
      kind: "tool";
      id: string;
      at: string;
      runId: string;
      name: string;
      status: string;
      summary: string;
      detail: string;
      patch: string;
    }
  | { kind: "files"; id: string; at: string; runId: string; paths: string[] }
  | {
      kind: "reasoning";
      id: string;
      at: string;
      runId: string;
      text: string;
      streaming: boolean;
    }
  | {
      kind: "plan";
      id: string;
      at: string;
      runId: string;
      steps: Array<{ text: string; status: string }>;
    }
  | {
      kind: "output";
      id: string;
      at: string;
      runId: string;
      channel: string;
      text: string;
    }
  | {
      kind: "error";
      id: string;
      at: string;
      runId: string;
      message: string;
      code: string;
    }
  | {
      kind: "notice";
      id: string;
      at: string;
      runId: string;
      label: string;
      text: string;
    }
  /**
   * A turn from the other side of a co-worked ticket.
   *
   * It sits in this transcript rather than in a panel elsewhere because that is where the work is being done:
   * their agent finding something is the kind of thing that should change what you ask yours to do next, and it
   * is no use to you on another tab. It is their workspace's turn, never this one's — nothing here is executed.
   */
  | {
      kind: "cowork";
      id: string;
      at: string;
      runId: null;
      workspace: string;
      author: string;
      body: string;
      messageKind: string;
      mine: boolean;
    };

type Ordered = {
  item: TranscriptItem;
  at: string;
  run: number;
  sequence: number;
};

function text(value: unknown): string {
  if (value === undefined || value === null) return "";
  return typeof value === "string"
    ? value
    : String(
        (value as any).message || (value as any).text || JSON.stringify(value),
      );
}

/**
 * Turns durable events into something that reads like a conversation: the answer grows in place, a tool call is one
 * line that changes status, and terminal output stays out of the way until asked for. A block closes when another kind
 * of activity interrupts it, so text and tool calls stay in the order the agent produced them.
 */
export function consoleTranscript(
  history: GatewayHistory | null,
): TranscriptItem[] {
  if (!history) return [];
  const ordered: Ordered[] = history.messages
    .filter(
      (message) => message.role === "user" || message.role === "assistant",
    )
    .map((message, index) => ({
      at: message.createdAt,
      run: -1,
      sequence: index,
      item:
        message.role === "user"
          ? {
              kind: "user" as const,
              id: `message-${message.id}`,
              at: message.createdAt,
              runId: message.runId,
              text: message.content,
            }
          : {
              kind: "assistant" as const,
              id: `message-${message.id}`,
              at: message.createdAt,
              runId: message.runId,
              text: message.content,
              streaming: false,
            },
    }));

  history.runs.forEach((run, runIndex) => {
    const active = !INACTIVE.has(run.status);
    // Runtimes chatter on stderr at startup. It is diagnostic material, so it is kept for a run that failed and dropped otherwise.
    const keepStderr = run.status === "failed";
    const seenNotices = new Set<string>();
    const tools = new Map<string, Extract<TranscriptItem, { kind: "tool" }>>();
    type Answer = Extract<TranscriptItem, { kind: "assistant" }>;
    type Output = Extract<TranscriptItem, { kind: "output" }>;
    type Reasoning = Extract<TranscriptItem, { kind: "reasoning" }>;
    let stream: Answer | null = null;
    let output: Output | null = null;
    let thinking: Reasoning | null = null;
    // A plan is one living checklist rather than a new line every time the agent ticks something off.
    let plan: Extract<TranscriptItem, { kind: "plan" }> | null = null;
    const push = (entry: Ordered) => ordered.push(entry);
    const interrupt = () => {
      stream = null;
      output = null;
      thinking = null;
    };

    for (const event of [...run.events].sort(
      (a, b) => a.sequence - b.sequence,
    )) {
      const base = {
        at: event.createdAt,
        run: runIndex,
        sequence: event.sequence,
      };
      const payload: Record<string, any> = event.payload || {};
      if (event.type === "output.delta") {
        const channel = String(payload.channel || "answer");
        const delta = String(payload.delta ?? payload.content ?? "");
        if (!delta) continue;
        if (channel === "reasoning") {
          stream = null;
          output = null;
          if (thinking) thinking.text += delta;
          else {
            const item: Reasoning = {
              kind: "reasoning",
              id: `thinking-${run.id}-${event.sequence}`,
              at: event.createdAt,
              runId: run.id,
              text: delta,
              streaming: false,
            };
            push({ ...base, item });
            thinking = item;
          }
          continue;
        }
        if (channel === "answer") {
          output = null;
          thinking = null;
          if (stream) stream.text += delta;
          else {
            const item: Answer = {
              kind: "assistant",
              id: `answer-${run.id}-${event.sequence}`,
              at: event.createdAt,
              runId: run.id,
              text: delta,
              streaming: false,
            };
            push({ ...base, item });
            stream = item;
          }
          continue;
        }
        stream = null;
        thinking = null;
        if (channel === "stderr" && !keepStderr) continue;
        if (output && output.channel === channel) output.text += `\n${delta}`;
        else {
          const item: Output = {
            kind: "output",
            id: `output-${run.id}-${event.sequence}`,
            at: event.createdAt,
            runId: run.id,
            channel,
            text: delta,
          };
          push({ ...base, item });
          output = item;
        }
        continue;
      }
      if (event.type === "tool.activity") {
        interrupt();
        const key = String(payload.id || event.sequence);
        const existing = tools.get(key);
        if (existing) {
          existing.status = String(payload.status || existing.status);
          if (payload.summary) existing.summary = String(payload.summary);
          // A step is started and then completed: the completion is what carries the output, so it fills in what was empty.
          if (payload.detail) existing.detail = String(payload.detail);
          if (payload.patch) existing.patch = String(payload.patch);
          continue;
        }
        const item: Extract<TranscriptItem, { kind: "tool" }> = {
          kind: "tool",
          id: `tool-${run.id}-${key}`,
          at: event.createdAt,
          runId: run.id,
          name: String(payload.name || "tool"),
          status: String(payload.status || "running"),
          summary: String(payload.summary || ""),
          detail: String(payload.detail || ""),
          patch: String(payload.patch || ""),
        };
        push({ ...base, item });
        tools.set(key, item);
        continue;
      }
      if (event.type === "plan.updated") {
        interrupt();
        const steps = (Array.isArray(payload.steps) ? payload.steps : [])
          .map((step: any) => ({
            text: String(step?.text || ""),
            status: String(step?.status || "pending"),
          }))
          .filter((step: { text: string }) => step.text);
        if (!steps.length) continue;
        if (plan) plan.steps = steps;
        else {
          const item: Extract<TranscriptItem, { kind: "plan" }> = {
            kind: "plan",
            id: `plan-${run.id}`,
            at: event.createdAt,
            runId: run.id,
            steps,
          };
          push({ ...base, item });
          plan = item;
        }
        continue;
      }
      if (event.type === "workspace.changed") {
        interrupt();
        const paths = (
          Array.isArray(payload.paths) ? payload.paths : [payload.path]
        )
          .filter(Boolean)
          .map(String);
        if (paths.length)
          push({
            ...base,
            item: {
              kind: "files",
              id: `files-${run.id}-${event.sequence}`,
              at: event.createdAt,
              runId: run.id,
              paths,
            },
          });
        continue;
      }
      if (event.type === "run.error") {
        interrupt();
        push({
          ...base,
          item: {
            kind: "error",
            id: `error-${run.id}-${event.sequence}`,
            at: event.createdAt,
            runId: run.id,
            message: text(payload.message) || "The run failed",
            code: String(payload.code || ""),
          },
        });
        continue;
      }
      if (SILENT_EVENTS.has(event.type)) continue;
      const label = NOTICE_LABELS[event.type] || event.type;
      const notice = text(
        payload.cause
          ? `${payload.cause}${payload.fix ? ` · ${payload.fix}` : ""}`
          : payload.reason ||
              payload.backend ||
              payload.description ||
              payload.modelId ||
              payload.status ||
              payload.resumeId,
      );
      // The same session or backend announced twice is one fact, not two.
      if (seenNotices.has(`${label}:${notice}`)) continue;
      seenNotices.add(`${label}:${notice}`);
      interrupt();
      push({
        ...base,
        item: {
          kind: "notice",
          id: `notice-${run.id}-${event.sequence}`,
          at: event.createdAt,
          runId: run.id,
          label,
          text: notice,
        },
      });
    }
    // Only the newest answer of a live run is still being written to.
    if (active && stream) stream.streaming = true;
    if (active && thinking) thinking.streaming = true;
  });

  return ordered
    .sort(
      (a, b) =>
        a.at.localeCompare(b.at) || a.run - b.run || a.sequence - b.sequence,
    )
    .map((entry) => entry.item);
}

/** Usage totals per run, shown as a footer rather than as another line in the conversation. */
export function consoleUsage(history: GatewayHistory | null) {
  const totals = {
    inputTokens: 0,
    outputTokens: 0,
    cachedInputTokens: 0,
    estimatedCostUsd: 0,
  };
  for (const run of history?.runs || []) {
    const usage: Record<string, any> = run.usage || {};
    totals.inputTokens += Number(usage.inputTokens || 0);
    totals.outputTokens += Number(usage.outputTokens || 0);
    totals.cachedInputTokens += Number(usage.cachedInputTokens || 0);
    totals.estimatedCostUsd += Number(usage.estimatedCostUsd || 0);
  }
  return totals;
}

/**
 * Applies a streamed event to the history already on screen. Returns null when the event belongs to a run this client
 * has never seen, which is the one case that still needs a full reload.
 */
export function applyConsoleEvent(
  history: GatewayHistory | null,
  event: GatewayRunEvent,
): GatewayHistory | null {
  if (!history) return null;
  const index = history.runs.findIndex((run) => run.id === event.runId);
  if (index < 0) return null;
  const run = history.runs[index];
  if (run.events.some((existing) => existing.sequence === event.sequence))
    return history;
  const runs = [...history.runs];
  // A run that says it finished has finished. Without this the stored status stayed at whatever the last full reload
  // saw, so a completed agent kept a Stop button and a blinking cursor until something else forced a refresh.
  const reported = ["run.status", "runtime.terminal"].includes(event.type)
    ? String((event.payload as any)?.status || "")
    : "";
  const status =
    reported && (INACTIVE.has(reported) || reported === "running")
      ? reported
      : run.status;
  runs[index] = {
    ...run,
    status,
    session:
      run.session && reported && INACTIVE.has(reported)
        ? { ...run.session, status: reported }
        : run.session,
    events: [...run.events, event],
  };
  return { ...history, runs };
}

export async function resolveConsoleTarget<
  T extends { selected: { runtimeId?: string; modelId?: string } },
>(
  runtimeId: string,
  selection: {
    id: string;
    kind: "model" | "route" | "policy" | "default";
    modelId?: string;
  },
  preview: (policyId: string) => Promise<T>,
) {
  if (selection.kind !== "policy")
    return {
      runtimeId,
      modelId: selection.kind === "model" ? selection.id : selection.modelId,
      routeId: selection.kind === "route" ? selection.id : undefined,
    };
  const route = selection.id;
  const decision = await preview(route);
  return {
    runtimeId: decision.selected.runtimeId || runtimeId,
    modelId: decision.selected.modelId,
    policyId: route,
    decision,
  };
}

export type ConsoleSuggestion = {
  id: string;
  label: string;
  value: string;
  recommended: boolean;
};

const LIST_ITEM = /^\s*(?:\d+[.)]|[-*•])\s+(.+?)\s*$/;
const RECOMMENDED = /\((?:recommended|suggested)\)|^\s*recommended[:,-]\s*/i;
const EMPHASIS = /(\*\*|__|\*|_|`)/g;

function cleanOption(raw: string) {
  const label = raw.replace(EMPHASIS, "").trim();
  const recommended = RECOMMENDED.test(label);
  const value = label
    .replace(RECOMMENDED, "")
    .replace(/\s{2,}/g, " ")
    .trim();
  return { label: value, value, recommended };
}

/**
 * The choices an agent offered, so a question can be answered with a click.
 *
 * A structured request carries its own options. Otherwise the agent usually just writes the question and numbers the
 * choices underneath it, the way it would in a terminal, so the trailing list of the last answer is read back as
 * options. Anything the agent marked as recommended is offered first.
 */
export function consoleSuggestions(
  items: TranscriptItem[],
  request?: { kind: string; metadata?: Record<string, any> } | null,
): ConsoleSuggestion[] {
  const order = (values: ConsoleSuggestion[]) =>
    [
      ...values.filter((value) => value.recommended),
      ...values.filter((value) => !value.recommended),
    ].slice(0, 8);

  if (request) {
    // An approval and a question set carry their own controls, so a second row of choices would only compete with them.
    if (request.kind === "approval" || request.kind === "questions") return [];
    const options = Array.isArray(request.metadata?.options)
      ? request.metadata?.options
      : [];
    const mapped = options
      .map((option: any, index: number) => {
        const raw =
          typeof option === "string"
            ? option
            : String(option?.label || option?.value || "");
        if (!raw.trim()) return null;
        const cleaned = cleanOption(raw);
        return {
          id: `request-${index}`,
          ...cleaned,
          recommended: cleaned.recommended || Boolean(option?.recommended),
        };
      })
      .filter(Boolean) as ConsoleSuggestion[];
    if (mapped.length > 1) return order(mapped);
  }

  const last = items[items.length - 1];
  if (!last || last.kind !== "assistant" || last.streaming) return [];
  const lines = last.text.split("\n");
  const options: ConsoleSuggestion[] = [];
  let index = lines.length - 1;
  for (; index >= 0; index -= 1) {
    const line = lines[index];
    if (!line.trim()) {
      if (options.length) continue;
      else continue;
    }
    const match = LIST_ITEM.exec(line);
    if (!match) break;
    const cleaned = cleanOption(match[1]);
    if (!cleaned.value || cleaned.value.length > 120) return [];
    options.unshift({ id: `answer-${index}`, ...cleaned });
  }
  if (options.length < 2) return [];
  // Only a question invites an answer: a numbered plan or a summary is not a menu.
  const lead = lines
    .slice(0, index + 1)
    .join(" ")
    .trim();
  if (!lead.endsWith("?") && !lead.endsWith(":")) return [];
  return order(options);
}

/**
 * True when re-rendering a row would produce the same thing. The transcript is rebuilt from events whenever anything
 * streams, so the rows themselves decide whether the work is worth doing.
 */
/**
 * The shared conversation of a co-worked ticket, as rows for the agent window.
 *
 * Both halves of it, not only theirs: the window should read as one conversation about one piece of work, and
 * hiding your own side of it would make their replies answer nothing. Merged by time with everything else, so a
 * turn from their agent lands where it actually happened relative to yours.
 */
export function coworkTranscriptItems(
  links: Array<{
    peerName: string;
    messages?: Array<{
      id: string;
      origin: "ours" | "theirs";
      kind: string;
      author: string;
      body: string;
      createdAt: string;
    }>;
  }>,
): TranscriptItem[] {
  return links.flatMap((link) =>
    (link.messages || []).map((message) => ({
      kind: "cowork" as const,
      id: `cowork-${message.id}`,
      at: message.createdAt,
      runId: null,
      workspace: link.peerName,
      author: message.origin === "ours" ? "" : message.author,
      body: message.body,
      messageKind: message.kind,
      mine: message.origin === "ours",
    })),
  );
}

export function sameTranscriptItem(a: TranscriptItem, b: TranscriptItem) {
  if (a === b) return true;
  if (a.kind !== b.kind || a.id !== b.id) return false;
  const other = b as any;
  if (a.kind === "assistant" || a.kind === "reasoning")
    return a.text === other.text && a.streaming === other.streaming;
  if (a.kind === "user") return a.text === other.text;
  if (a.kind === "tool")
    return (
      a.status === other.status &&
      a.summary === other.summary &&
      a.detail === other.detail &&
      a.patch === other.patch
    );
  if (a.kind === "plan")
    return (
      a.steps.length === other.steps.length &&
      a.steps.every(
        (step, index) =>
          step.text === other.steps[index].text &&
          step.status === other.steps[index].status,
      )
    );
  if (a.kind === "files")
    return (
      a.paths.length === other.paths.length &&
      a.paths.every((path, index) => path === other.paths[index])
    );
  if (a.kind === "output")
    return a.channel === other.channel && a.text === other.text;
  if (a.kind === "error")
    return a.message === other.message && a.code === other.code;
  // A turn from the other side never changes once it has arrived; the id settles it.
  if (a.kind === "cowork") return a.body === other.body;
  return a.text === other.text && a.label === other.label;
}
