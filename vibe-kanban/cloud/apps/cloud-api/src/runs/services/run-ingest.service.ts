import { Injectable, Logger } from '@nestjs/common';
import { Transactional } from '@nestplatform/transactional';
import {
  canTransitionRun,
  CONSOLE_CHANNELS,
  roomForRun,
  toTimestamp,
  validateDeviceEvent,
} from '@vibe-kanban-cloud/contracts';
import type {
  CommandAcknowledgement,
  DeviceCapability,
  DeviceEvent,
  EventAcknowledgement,
  InputRequestedPayload,
  RunErrorPayload,
  RunState,
  RunStatusPayload,
} from '@vibe-kanban-cloud/contracts';
import { AuditService } from '../../audit/services/audit.service';
import { OutboxRepository } from '../../outbox/repositories/outbox.repository';
import { WorkspaceRepository } from '../../workspaces/repositories/workspace.repository';
import { ExecutionLeaseRepository } from '../repositories/execution-lease.repository';
import { RunCommandRepository } from '../repositories/run-command.repository';
import { RunEventRepository } from '../repositories/run-event.repository';
import { RunRepository } from '../repositories/run.repository';
import { RunOrchestrationService } from './run-orchestration.service';
import type { Run } from '../types/run.type';

/** The run state each terminal or blocking event implies, when the event does not state one itself. */
const STATE_BY_EVENT_KIND: Partial<Record<DeviceEvent['kind'], RunState>> = {
  'input.requested': 'waiting_for_input',
  'approval.requested': 'waiting_for_approval',
  'run.completed': 'completed',
  'run.error': 'failed',
};

@Injectable()
export class RunIngestService {
  private readonly logger = new Logger(RunIngestService.name);

  constructor(
    private readonly runRepository: RunRepository,
    private readonly runEventRepository: RunEventRepository,
    private readonly runCommandRepository: RunCommandRepository,
    private readonly leaseRepository: ExecutionLeaseRepository,
    private readonly workspaceRepository: WorkspaceRepository,
    private readonly orchestrationService: RunOrchestrationService,
    private readonly outboxRepository: OutboxRepository,
    private readonly auditService: AuditService,
  ) {}

  /**
   * Records what the device said about a command it was sent.
   *
   * `received` and `accepted` are separate on purpose. The first means the device has the command durably and
   * will not lose it across a restart; the second means it passed validation and work has begun. A device that
   * acknowledges receipt and then rejects the command has told the truth at both points.
   */
  @Transactional()
  async acknowledgeCommand(
    deviceId: string,
    acknowledgement: CommandAcknowledgement,
  ): Promise<void> {
    const command = await this.runCommandRepository.findById(acknowledgement.commandId);

    if (!command || command.deviceId !== deviceId) {
      this.logger.warn(
        `device ${deviceId} acknowledged command ${acknowledgement.commandId}, which it was not sent`,
      );

      return;
    }

    const target =
      acknowledgement.status === 'received'
        ? 'received'
        : acknowledgement.status === 'accepted'
          ? 'accepted'
          : 'rejected';

    const updated = await this.runCommandRepository.transition(
      command.id,
      command.state,
      target,
      acknowledgement.reason,
    );

    if (!updated) {
      // A repeated acknowledgement after a reconnect is normal and means nothing is wrong.
      return;
    }

    if (target === 'rejected') {
      await this.auditService.record({
        organizationId: command.organizationId,
        actorDeviceId: deviceId,
        action: 'command.rejected',
        subjectType: 'command',
        subjectId: command.id,
        outcome: 'denied',
        metadata: { kind: command.kind, reason: acknowledgement.reason ?? '' },
      });

      const run = await this.runRepository.findByIdForDevice(command.runId, deviceId);

      if (run && command.kind === 'agent.start') {
        await this.orchestrationService.failRun(
          run,
          'permission_denied',
          acknowledgement.reason ?? 'the device refused the command',
        );
      }
    }
  }

  /**
   * Stores a batch of events and tells the device how far it may prune its outbox.
   *
   * The acknowledgement is returned only after everything in the batch is committed, so a device that never
   * hears back safely resends. That is the whole reason the device keeps its own copy until this returns.
   */
  @Transactional()
  async ingestEvents(
    deviceId: string,
    organizationId: string,
    events: DeviceEvent[],
  ): Promise<EventAcknowledgement[]> {
    const highestByRun = new Map<string, number>();

    for (const candidate of events) {
      const validation = validateDeviceEvent(candidate);

      if (!validation.ok) {
        this.logger.warn(
          `device ${deviceId} sent an invalid event: ${validation.errors.join('; ')}`,
        );
        continue;
      }

      const event = validation.value;
      const run = await this.runRepository.findByIdForDevice(event.runId, deviceId);

      if (!run) {
        // Either the run belongs to another device or it no longer exists. Neither is something this device
        // may write to, so the event is dropped rather than stored under a run it does not own.
        this.logger.warn(`device ${deviceId} sent an event for run ${event.runId}, which it does not hold`);
        continue;
      }

      const { stored, duplicate } = await this.runEventRepository.append(event, organizationId);

      highestByRun.set(
        event.runId,
        Math.max(highestByRun.get(event.runId) ?? 0, stored.sequence),
      );

      if (duplicate) {
        continue;
      }

      await this.outboxRepository.enqueue({
        organizationId,
        targetKind: 'room',
        room: roomForRun(event.runId),
        channel: CONSOLE_CHANNELS.runEvent,
        payload: { ...stored, receivedAt: stored.receivedAt },
      });

      await this.project(run, event);
    }

    const acknowledgements: EventAcknowledgement[] = [];

    for (const [runId, sequence] of highestByRun) {
      await this.runEventRepository.acknowledgeThrough(runId, sequence);
      acknowledgements.push({ runId, throughSequence: sequence, at: toTimestamp() });
    }

    return acknowledgements;
  }

  /**
   * Moves the run to whatever state the event implies.
   *
   * The device is the authority on what its process is doing, but not on what transitions are legal, so an
   * implied state that the machine forbids is logged and ignored rather than forced. That keeps a confused or
   * hostile connector from driving a completed run back into `running`.
   */
  private async project(run: Run, event: DeviceEvent): Promise<void> {
    if (event.kind === 'input.requested') {
      const payload = event.payload as InputRequestedPayload;
      await this.runEventRepository.recordQuestion(
        run.id,
        run.organizationId,
        payload.requestId,
        payload.prompt,
        payload.sensitive,
      );
    }

    const implied =
      event.kind === 'run.status'
        ? (event.payload as RunStatusPayload).status
        : STATE_BY_EVENT_KIND[event.kind];

    if (!implied || implied === run.state) {
      return;
    }

    if (!canTransitionRun(run.state, implied)) {
      this.logger.warn(
        `ignored ${event.kind} implying ${run.state} -> ${implied} for run ${run.id}`,
      );

      return;
    }

    const lastError =
      event.kind === 'run.error' ? (event.payload as RunErrorPayload) : undefined;
    const updated = await this.runRepository.transition(run.id, run.state, implied, {
      ...(lastError ? { lastError } : {}),
    });

    if (!updated) {
      return;
    }

    if (implied === 'completed' || implied === 'failed' || implied === 'cancelled') {
      const lease = await this.leaseRepository.findActiveForRun(run.id);

      if (lease) {
        await this.leaseRepository.transition(
          lease.id,
          lease.state,
          implied === 'completed' ? 'completed' : 'failed',
        );
      }

      await this.auditService.record({
        organizationId: run.organizationId,
        projectId: run.projectId,
        actorDeviceId: run.deviceId,
        action: `run.${implied}`,
        subjectType: 'run',
        subjectId: run.id,
        outcome: implied === 'completed' ? 'success' : 'failure',
      });
    }

    await this.orchestrationService.broadcastState(updated);
  }

  /**
   * Reconciles after a device connects: record what it can reach, and hand back the work it should be holding.
   *
   * The connector compares `pendingCommands` against its own inbox and `activeRuns` against its own processes,
   * so both sides converge on the same picture before any new work flows.
   */
  @Transactional()
  async reconcileConnection(
    deviceId: string,
    organizationId: string,
    workspaces: Array<{
      workspaceId: string;
      available: boolean;
      branch: string | null;
      remoteFingerprint: string | null;
      capabilities: readonly DeviceCapability[];
    }>,
  ): Promise<{ pendingCommandIds: string[]; activeRunIds: string[] }> {
    for (const workspace of workspaces) {
      await this.workspaceRepository.reportWorkspace({
        deviceId,
        organizationId,
        workspaceId: workspace.workspaceId,
        available: workspace.available,
        branch: workspace.branch,
        remoteFingerprint: workspace.remoteFingerprint,
        capabilities: [...workspace.capabilities],
      });
    }

    const pending = await this.runCommandRepository.listUndelivered(deviceId);
    const activeRuns = await this.runRepository.listActiveForDevice(deviceId);

    for (const run of activeRuns) {
      if (run.state === 'interrupted' || run.state === 'orphaned') {
        await this.runRepository.transition(run.id, run.state, 'dispatched');
      }
    }

    return {
      pendingCommandIds: pending.map((command) => command.id),
      activeRunIds: activeRuns.map((run) => run.id),
    };
  }

  /**
   * Marks everything the device was holding as interrupted rather than failed.
   *
   * A dropped socket says nothing about the child process on the other side; it may well still be running. The
   * run stays recoverable until the device comes back and says otherwise, or a sweep gives up on it.
   */
  @Transactional()
  async handleDisconnect(deviceId: string): Promise<void> {
    await this.workspaceRepository.markDeviceWorkspacesUnavailable(deviceId);
    await this.leaseRepository.releaseForDevice(deviceId);

    for (const run of await this.runRepository.listActiveForDevice(deviceId)) {
      if (!canTransitionRun(run.state, 'interrupted')) {
        continue;
      }

      const interrupted = await this.runRepository.transition(
        run.id,
        run.state,
        'interrupted',
      );

      if (interrupted) {
        await this.orchestrationService.broadcastState(
          interrupted,
          'the device disconnected',
        );
      }
    }
  }

  listEvents(runId: string, afterSequence: number, limit: number) {
    return this.runEventRepository.list(runId, afterSequence, limit);
  }

  listOpenQuestions(runId: string) {
    return this.runEventRepository.listOpenQuestions(runId);
  }
}
