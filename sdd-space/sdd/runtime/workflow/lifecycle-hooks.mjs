import { randomUUID } from "node:crypto";

export const lifecycleHookNames = Object.freeze([
  "onPhaseEnter",
  "beforeContextAssemble",
  "beforeToolCall",
  "afterToolCall",
  "beforePhaseTransition",
  "onHumanGate",
  "onSubagentSpawn",
  "onSubagentMerge",
  "onPhaseExit",
  "onTraceEvent",
]);

export function dispatchLifecycleHook(hooks, name, payload) {
  if (!lifecycleHookNames.includes(name)) throw new Error(`Unknown lifecycle hook: ${name}`);
  const handler = hooks?.[name];
  const result = handler ? handler(payload) : undefined;
  const trace = { trace_id: randomUUID(), hook_event: name, payload, outcome: "ok" };
  if (name !== "onTraceEvent" && hooks?.onTraceEvent) hooks.onTraceEvent(trace);
  return result;
}
