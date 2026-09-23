import { spawn } from 'node:child_process';
import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { redact, toTimestamp } from '@vibe-kanban-cloud/contracts';
import type {
  AgentStartPayload,
  DeviceEvent,
  EventKind,
  EventPayloadMap,
  PermissionScope,
} from '@vibe-kanban-cloud/contracts';
import { resolveWithin, toWorkspaceRelative } from '../utils/path-safety.util';
import type { WorkspaceMapping } from '../types/connector.type';

export type EmitEvent = <Kind extends EventKind>(
  runId: string,
  commandId: string | null,
  kind: Kind,
  payload: EventPayloadMap[Kind],
) => void;

type RunningProcess = {
  runId: string;
  commandId: string;
  child: ChildProcessWithoutNullStreams;
  workspace: WorkspaceMapping;
};

/**
 * Where a run actually happens.
 *
 * This is the boundary the whole architecture exists to protect: the only place a child process is started, and
 * the only place the workspace's absolute path is used. It gets the path from the local mapping, never from the
 * command, and it hands the process a deliberately small environment rather than the one this app inherited.
 */
export class ExecutionTargetService {
  private readonly running = new Map<string, RunningProcess>();

  constructor(private readonly emit: EmitEvent) {}

  /**
   * The environment a run is given.
   *
   * An allowlist rather than a filter, because the failure modes differ: a filter that misses a variable leaks
   * it, an allowlist that misses one breaks a run visibly and gets fixed. Network-restricted runs additionally
   * lose their proxy settings, so "restricted" means something on the device rather than only in the record.
   */
  private environmentFor(workspace: WorkspaceMapping, permission: PermissionScope): NodeJS.ProcessEnv {
    const allowed = ['PATH', 'HOME', 'USER', 'LOGNAME', 'SHELL', 'LANG', 'LC_ALL', 'TZ', 'TMPDIR'];
    const environment: NodeJS.ProcessEnv = {};

    for (const key of allowed) {
      if (process.env[key] !== undefined) {
        environment[key] = process.env[key];
      }
    }

    if (permission.network === 'enabled') {
      for (const key of ['HTTP_PROXY', 'HTTPS_PROXY', 'NO_PROXY', 'http_proxy', 'https_proxy']) {
        if (process.env[key] !== undefined) {
          environment[key] = process.env[key];
        }
      }
    }

    environment.VIBE_KANBAN_WORKSPACE = workspace.root;

    return environment;
  }

  /**
   * Builds the command line for a runtime.
   *
   * `echo` is a real runtime here, not a placeholder to delete later: it is what makes a read-only run testable
   * end to end on a machine with no agent installed, which is exactly the first slice the roadmap asks for.
   */
  private commandFor(
    payload: AgentStartPayload,
    permission: PermissionScope,
  ): { executable: string; args: string[] } {
    switch (payload.runtime) {
      case 'claude-code':
        return {
          executable: 'claude',
          args: [
            '-p',
            payload.prompt,
            '--output-format',
            'stream-json',
            ...(permission.mode === 'read-only' ? ['--permission-mode', 'plan'] : []),
            ...(payload.resumeId ? ['--resume', payload.resumeId] : []),
          ],
        };
      case 'codex':
        return {
          executable: 'codex',
          args: [
            'exec',
            '--json',
            '--sandbox',
            permission.mode === 'read-only' ? 'read-only' : 'workspace-write',
            payload.prompt,
          ],
        };
      default:
        return { executable: process.execPath, args: ['-e', ECHO_RUNTIME, payload.prompt] };
    }
  }

  start(
    runId: string,
    commandId: string,
    workspace: WorkspaceMapping,
    permission: PermissionScope,
    payload: AgentStartPayload,
  ): void {
    if (this.running.has(runId)) {
      // The run is already going. Starting a second process would be the exact duplicate execution the whole
      // idempotency chain exists to prevent, so this is a no-op rather than an error.
      return;
    }

    // Resolving every instruction file before launching means a command naming a path outside the workspace
    // fails before anything runs, rather than partway through a session.
    for (const file of payload.instructionFiles) {
      resolveWithin(workspace.root, file);
    }

    const { executable, args } = this.commandFor(payload, permission);
    const child = spawn(executable, args, {
      cwd: workspace.root,
      env: this.environmentFor(workspace, permission),
      stdio: ['pipe', 'pipe', 'pipe'],
    }) as ChildProcessWithoutNullStreams;

    this.running.set(runId, { runId, commandId, child, workspace });
    this.emit(runId, commandId, 'run.status', { status: 'running' });

    child.stdout.on('data', (chunk: Buffer) => {
      this.emit(runId, commandId, 'output.delta', {
        channel: 'answer',
        delta: redact(chunk.toString('utf8')),
      });
    });

    child.stderr.on('data', (chunk: Buffer) => {
      this.emit(runId, commandId, 'output.delta', {
        channel: 'stderr',
        delta: redact(chunk.toString('utf8')),
      });
    });

    child.on('error', (error: Error) => {
      this.running.delete(runId);
      this.emit(runId, commandId, 'run.error', {
        code: 'runtime_unavailable',
        message: `${executable} could not be started: ${error.message}`,
        retryable: false,
      });
    });

    child.on('close', (code: number | null, signal: string | null) => {
      this.running.delete(runId);

      if (signal) {
        this.emit(runId, commandId, 'run.status', {
          status: 'cancelled',
          reason: `the process was stopped with ${signal}`,
        });

        return;
      }

      if (code === 0) {
        this.emit(runId, commandId, 'run.completed', {
          usage: {
            inputTokens: 0,
            outputTokens: 0,
            cachedInputTokens: 0,
            totalTokens: 0,
            final: true,
          },
          finishReason: 'stop',
        });

        return;
      }

      this.emit(runId, commandId, 'run.error', {
        code: 'runtime_interrupted',
        message: `${executable} exited with code ${String(code)}`,
        retryable: false,
      });
    });
  }

  /** Feeds an answer to a waiting process. */
  input(runId: string, text: string): boolean {
    const running = this.running.get(runId);

    if (!running) {
      return false;
    }

    running.child.stdin.write(`${text}\n`);

    return true;
  }

  /**
   * Stops a run.
   *
   * A graceful stop gets `SIGTERM` and is allowed to wind down; `force` escalates to `SIGKILL`. The difference
   * matters for an agent mid-write: one lets it finish the file, the other does not.
   */
  cancel(runId: string, force: boolean): boolean {
    const running = this.running.get(runId);

    if (!running) {
      return false;
    }

    running.child.kill(force ? 'SIGKILL' : 'SIGTERM');

    return true;
  }

  isRunning(runId: string): boolean {
    return this.running.has(runId);
  }

  activeRunIds(): string[] {
    return [...this.running.keys()];
  }

  /** Paths reported to the cloud are made workspace-relative first; anything outside is dropped, not sent. */
  relativizePaths(workspace: WorkspaceMapping, paths: string[]): string[] {
    return paths
      .map((path) => toWorkspaceRelative(workspace.root, path))
      .filter((path): path is string => path !== null);
  }

  shutdown(): void {
    for (const running of this.running.values()) {
      running.child.kill('SIGTERM');
    }

    this.running.clear();
  }

  static newEventId(): string {
    return randomUUID();
  }

  static timestamp(): string {
    return toTimestamp();
  }
}

/**
 * The `echo` runtime: reads the prompt, reports a couple of lines, and exits cleanly.
 *
 * It exists so that "a cloud user can start a read-only run, stream output, and see it finish" can be verified
 * on any machine, without Codex or Claude installed and without a provider credential.
 */
const ECHO_RUNTIME = `
const prompt = process.argv[1] || '';
process.stdout.write('vibe-kanban echo runtime\\n');
process.stdout.write('workspace: ' + (process.env.VIBE_KANBAN_WORKSPACE || 'unknown') + '\\n');
process.stdout.write('prompt: ' + prompt.slice(0, 500) + '\\n');
setTimeout(() => {
  process.stdout.write('done\\n');
  process.exit(0);
}, 250);
`;

export type { DeviceEvent };
