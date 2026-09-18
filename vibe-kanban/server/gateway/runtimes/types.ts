import type { ChildProcessWithoutNullStreams } from "node:child_process";

export type RuntimeKind = "codex" | "claude-code";

/**
 * The provider a run was routed to. Codex reads its endpoint from a config file, so the launch has to name the
 * provider explicitly, or whatever `model_provider` the host config happens to set would win instead.
 */
export type RuntimeProvider = {
  id: string;
  name: string;
  protocol: string;
  baseUrl: string;
  /** The variable holding the credential, empty when the provider has none to inject. */
  authVar: string;
  wireApi: string;
};

export type RuntimeLaunch = {
  sessionId: string;
  prompt: string;
  model?: string;
  resumeId?: string;
  environment?: Record<string, string>;
  provider?: RuntimeProvider;
};

export type RuntimeInputResponse = string | Record<string, unknown>;
export type RuntimeEvent = { type: string; payload: any };
export type RuntimeTerminal = {
  status: "completed" | "failed" | "cancelled";
  error?: Error;
};

export type RuntimeDetection = {
  id: RuntimeKind;
  name: string;
  backend: string;
  executable?: string;
  available: boolean;
  version: string;
  degradedReason?: string;
  supportsResume: boolean;
  supportsStructuredEvents: boolean;
};

export type RuntimeBackendLaunch = RuntimeLaunch & {
  workspace: any;
  environment: Record<string, string>;
  killAfterMs: number;
  emit(event: RuntimeEvent): void;
};

export type RuntimeHandle = {
  processId?: number;
  input(value: string): void | Promise<void>;
  answer?(
    requestId: string,
    response: RuntimeInputResponse,
  ): void | Promise<void>;
  cancel(): Promise<void>;
  close?(): Promise<void>;
  done: Promise<RuntimeTerminal>;
  hasSideEffects?(): boolean;
};

export type RuntimeBackend = {
  id: RuntimeKind;
  name: string;
  backend: string;
  detect(environment: Record<string, string>): RuntimeDetection;
  launch(input: RuntimeBackendLaunch): Promise<RuntimeHandle>;
};

export type RuntimeDefinition = {
  id: RuntimeKind;
  name: string;
  executable: string;
  detectArgs: string[];
  buildArgs(input: RuntimeLaunch & { workspace: any }): string[];
  encodeInput?(value: string): string;
  promptOnStdin?: boolean;
  parseLine(line: string): Array<{ type: string; payload: any }>;
};

export type RunningRuntime = {
  sessionId: string;
  process: ChildProcessWithoutNullStreams;
  cancel(): Promise<void>;
  input(value: string): void;
};
