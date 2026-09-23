import type { ExecutionLeaseState } from '@vibe-kanban-cloud/contracts';

export type ExecutionLease = {
  id: string;
  runId: string;
  organizationId: string;
  deviceId: string | null;
  state: ExecutionLeaseState;
  workerId: string | null;
  expiresAt: string | null;
  attempts: number;
};

export type ExecutionLeaseRow = {
  id: string;
  run_id: string;
  organization_id: string;
  device_id: string | null;
  state: ExecutionLeaseState;
  worker_id: string | null;
  expires_at: Date | null;
  attempts: number;
};
