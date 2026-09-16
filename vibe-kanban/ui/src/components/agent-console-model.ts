import type { TicketDetail } from "../types/kanban";
import type { GatewayHistory } from "../types/gateway";

const INACTIVE = new Set(["completed", "failed", "cancelled", "interrupted", "orphaned"]);

export function activeConsoleRun(history: GatewayHistory | null) {
  return history ? [...history.runs].reverse().find((run) => run.session && !INACTIVE.has(run.status)) : undefined;
}

export function resumableConsoleRun(history: GatewayHistory | null) {
  return history ? [...history.runs].reverse().find((run) => run.session) : undefined;
}

export function consoleRunAction(status: string) {
  if (["interrupted", "orphaned"].includes(status)) return "resume";
  if (["completed", "failed", "cancelled"].includes(status)) return "retry";
  return null;
}

export function buildTicketAgentPrompt(ticket: TicketDetail | null, prompt: string, includeContext: boolean) {
  if (!ticket || !includeContext) return prompt;
  return [
    `Work on VK-${ticket.id}: ${ticket.title}`,
    ticket.specification ? `Specification:\n${ticket.specification}` : "",
    ticket.execution_plan ? `Approved execution plan:\n${ticket.execution_plan}` : "",
    ticket.open_questions ? `Open questions:\n${ticket.open_questions}` : "",
    `User request:\n${prompt}`,
  ].filter(Boolean).join("\n\n");
}

export function consoleTimeline(history: GatewayHistory | null) {
  if (!history) return [];
  return [
    ...history.messages.map((message) => ({ id: `message-${message.id}`, at: message.createdAt, label: message.role, payload: { content: message.content }, runId: message.runId })),
    ...history.runs.flatMap((run) => run.events.map((event) => ({ id: `event-${event.runId}-${event.sequence}`, at: event.createdAt, label: event.type, payload: event.payload, runId: event.runId }))),
  ].sort((a, b) => a.at.localeCompare(b.at));
}

export async function resolveConsoleTarget<T extends { selected: { runtimeId?: string; modelId?: string } }>(runtimeId: string, selection: { id: string; kind: "model" | "route" | "policy" | "default"; modelId?: string }, preview: (policyId: string) => Promise<T>) {
  if (selection.kind !== "policy") return { runtimeId, modelId: selection.kind === "model" ? selection.id : selection.modelId, routeId: selection.kind === "route" ? selection.id : undefined };
  const route = selection.id;
  const decision = await preview(route);
  return { runtimeId: decision.selected.runtimeId || runtimeId, modelId: decision.selected.modelId, policyId: route, decision };
}
