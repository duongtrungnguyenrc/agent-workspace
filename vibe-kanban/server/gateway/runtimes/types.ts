import type { ChildProcessWithoutNullStreams } from "node:child_process";

export type RuntimeKind = "codex" | "claude-code";

export type RuntimeLaunch = {
  sessionId: string;
  prompt: string;
  model?: string;
  resumeId?: string;
  environment?: Record<string, string>;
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
