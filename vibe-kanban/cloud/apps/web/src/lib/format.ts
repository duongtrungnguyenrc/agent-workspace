import type { RunEvent } from '../types/api';

export const shortTime = (iso: string): string => iso.slice(11, 19);

/** Renders one event as a line of transcript. Unknown kinds fall back to their payload rather than vanishing. */
export const describeEvent = (event: RunEvent): string => {
  const payload = event.payload as Record<string, unknown>;

  switch (event.kind) {
    case 'output.delta':
      return String(payload.delta ?? '');
    case 'run.status':
      return `— ${String(payload.status ?? '')}${payload.reason ? `: ${String(payload.reason)}` : ''}`;
    case 'input.requested':
      return `? ${String(payload.prompt ?? 'the agent asked a question')}`;
    case 'approval.requested':
      return `! approval requested: ${String(payload.summary ?? '')}`;
    case 'tool.activity':
      return `· ${String(payload.name ?? 'tool')} ${String(payload.status ?? '')}`;
    case 'workspace.changed':
      return `· changed ${(payload.paths as string[] | undefined)?.join(', ') ?? ''}`;
    case 'run.error':
      return `× ${String(payload.code ?? 'error')}: ${String(payload.message ?? '')}`;
    case 'run.completed':
      return `✓ finished (${String(payload.finishReason ?? 'stop')})`;
    default:
      return JSON.stringify(payload);
  }
};

export const STATE_TONE: Record<string, string> = {
  queued: 'text-[var(--color-muted)]',
  scheduling: 'text-amber-600',
  dispatched: 'text-amber-600',
  running: 'text-blue-600',
  waiting_for_input: 'text-violet-600',
  waiting_for_approval: 'text-violet-600',
  stopping: 'text-amber-600',
  completed: 'text-emerald-600',
  failed: 'text-rose-600',
  cancelled: 'text-[var(--color-muted)]',
  interrupted: 'text-amber-600',
  orphaned: 'text-rose-600',
};
