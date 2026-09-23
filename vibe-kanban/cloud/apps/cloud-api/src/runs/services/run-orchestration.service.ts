import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { randomUUID } from 'node:crypto';
import { Transactional } from '@nestplatform/transactional';
import {
  capabilityForMode,
  CONSOLE_CHANNELS,
  ProtocolViolation,
  protocolError,
  roomForRun,
  roomForProject,
} from '@vibe-kanban-cloud/contracts';
import type { ApprovalBinding, RunState } from '@vibe-kanban-cloud/contracts';
import { AuditService } from '../../audit/services/audit.service';
import { getProtocolConfig } from '../../config/utils/config-reader.util';
import { OutboxRepository } from '../../outbox/repositories/outbox.repository';
import { WorkspaceRepository } from '../../workspaces/repositories/workspace.repository';
import { ExecutionLeaseRepository } from '../repositories/execution-lease.repository';
import { RunEventRepository } from '../repositories/run-event.repository';
import { RunRepository } from '../repositories/run.repository';
import { ApprovalService } from './approval.service';
import { CommandDispatchService } from './command-dispatch.service';
import type { CreateRunCommand, Run } from '../types/run.type';

/** Identifies this process in a lease. A restart produces a new one, which is what lets the old lease expire. */
const WORKER_ID = `${process.pid}-${randomUUID().slice(0, 8)}`;

@Injectable()
export class RunOrchestrationService {
  private readonly logger = new Logger(RunOrchestrationService.name);

  constructor(
    private readonly runRepository: RunRepository,
    private readonly runEventRepository: RunEventRepository,
    private readonly leaseRepository: ExecutionLeaseRepository,
    private readonly workspaceRepository: WorkspaceRepository,
    private readonly approvalService: ApprovalService,
    private readonly commandDispatchService: CommandDispatchService,
    private readonly outboxRepository: OutboxRepository,
    private readonly configService: ConfigService,
    private readonly auditService: AuditService,
  ) {}

  /**
   * Creates a run and, when a device is available, dispatches it.
   *
   * Authority is resolved before anything is created: a run above read-only must name an approval, and that
   * approval must still cover exactly this plan and this scope. A run that cannot prove its authority is never
   * written, so there is no half-authorized row for a later sweep to pick up and act on.
   */
  @Transactional()
  async createRun(command: CreateRunCommand): Promise<Run> {
    const workspace = await this.workspaceRepository.findById(
      command.organizationId,
      command.workspaceId,
    );

    if (!workspace || workspace.projectId !== command.projectId) {
      throw new NotFoundException('Workspace not found in this project');
    }

    let binding: ApprovalBinding | undefined;

    if (command.permission.mode !== 'read-only' || command.permission.secrets) {
      if (!command.approvalId) {
        throw new ProtocolViolation(
          'approval_required',
          'a run above read-only must name an approved plan',
        );
      }

      binding = await this.approvalService.bindingFor(
        command.organizationId,
        command.projectId,
        command.approvalId,
        command.permission,
      );
    }

    const { run, created } = await this.runRepository.create(command);

    if (!created) {
      // The same idempotency key already produced a run. Returning it is the whole point of the key: a retried
      // request must not start a second agent.
      return run;
    }

    await this.auditService.record({
      organizationId: run.organizationId,
      projectId: run.projectId,
      actorUserId: run.requestedBy,
      action: 'run.created',
      subjectType: 'run',
      subjectId: run.id,
      metadata: {
        workspaceId: run.workspaceId,
        runtime: run.runtime,
        permission: run.permission,
        approvalId: run.approvalId,
      },
    });

    return this.schedule(run, command, binding);
  }

  /**
   * Finds a device that can serve the run's workspace, takes the lease, and issues the start command.
   *
   * A run with no eligible device stays queued rather than failing. An offline laptop is not a broken workspace,
   * and treating it as one would turn "close the lid" into "lose the work".
   */
  @Transactional()
  async schedule(
    run: Run,
    command: Pick<CreateRunCommand, 'instructionFiles' | 'skills'>,
    binding: ApprovalBinding | undefined,
  ): Promise<Run> {
    const scheduling = await this.runRepository.transition(run.id, run.state, 'scheduling');

    if (!scheduling) {
      return run;
    }

    const capability = capabilityForMode(run.permission.mode);
    const candidates = await this.workspaceRepository.findEligibleDevices(
      run.workspaceId,
      capability,
    );
    const deviceId = candidates[0]?.deviceId;

    if (!deviceId) {
      const queued = await this.runRepository.transition(run.id, 'scheduling', 'queued');
      await this.broadcastState(queued ?? scheduling, 'no eligible device is online');

      return queued ?? scheduling;
    }

    const protocol = getProtocolConfig(this.configService);
    const lease = await this.leaseRepository.claim(
      run.id,
      run.organizationId,
      deviceId,
      WORKER_ID,
      protocol.leaseTtlSeconds,
    );

    if (!lease) {
      // Another replica is already scheduling this run. Backing off is correct: the winner will dispatch it.
      this.logger.log(`run ${run.id} is already leased elsewhere`);

      return scheduling;
    }

    await this.commandDispatchService.issue({
      kind: 'agent.start',
      runId: run.id,
      organizationId: run.organizationId,
      projectId: run.projectId,
      userId: run.requestedBy,
      deviceId,
      workspaceId: run.workspaceId,
      permission: run.permission,
      ...(binding ? { approval: binding } : {}),
      idempotencyKey: `${run.idempotencyKey}:start`,
      payload: {
        runtime: run.runtime,
        prompt: run.prompt,
        instructionFiles: command.instructionFiles,
        skills: command.skills,
        ...(run.resumeId ? { resumeId: run.resumeId } : {}),
      },
    });

    const dispatched = await this.runRepository.transition(
      run.id,
      'scheduling',
      'dispatched',
      { deviceId },
    );

    await this.broadcastState(dispatched ?? scheduling);

    return dispatched ?? scheduling;
  }

  async get(organizationId: string, runId: string): Promise<Run> {
    const run = await this.runRepository.findById(organizationId, runId);

    if (!run) {
      throw new NotFoundException('Run not found');
    }

    return run;
  }

  list(organizationId: string, projectId: string, limit: number): Promise<Run[]> {
    return this.runRepository.listForProject(organizationId, projectId, limit);
  }

  /**
   * Answers a question the agent asked.
   *
   * The answer is refused unless the question is still open, which closes the window where two people answer the
   * same prompt and the second answer arrives as an unexplained extra message in the agent's input.
   */
  @Transactional()
  async answer(
    organizationId: string,
    runId: string,
    requestId: string,
    text: string,
    userId: string,
  ): Promise<Run> {
    const run = await this.get(organizationId, runId);

    if (!run.deviceId) {
      throw new ProtocolViolation('device_offline', 'the run is not attached to a device');
    }

    if (run.state !== 'waiting_for_input') {
      throw new ProtocolViolation(
        'invalid_request',
        `the run is ${run.state} and is not waiting for input`,
      );
    }

    const { command } = await this.commandDispatchService.issue({
      kind: 'agent.input',
      runId: run.id,
      organizationId: run.organizationId,
      projectId: run.projectId,
      userId,
      deviceId: run.deviceId,
      workspaceId: run.workspaceId,
      permission: run.permission,
      idempotencyKey: `${run.idempotencyKey}:input:${requestId}`,
      payload: { requestId, text },
    });

    const recorded = await this.runEventRepository.answerQuestion(
      run.id,
      requestId,
      userId,
      command.id,
    );

    if (!recorded) {
      throw new ProtocolViolation(
        'invalid_request',
        'that question has already been answered, or was never asked',
      );
    }

    await this.auditService.record({
      organizationId,
      projectId: run.projectId,
      actorUserId: userId,
      action: 'run.answered',
      subjectType: 'run',
      subjectId: run.id,
      metadata: { requestId },
    });

    const running = await this.runRepository.transition(run.id, 'waiting_for_input', 'running');
    await this.broadcastState(running ?? run);

    return running ?? run;
  }

  /**
   * Asks the device to stop.
   *
   * Cancellation is a request until the device confirms it, so the run moves to `stopping` rather than straight
   * to `cancelled`. A run shown as cancelled while a child process is still writing files would be a lie in the
   * one place it matters most.
   */
  @Transactional()
  async cancel(
    organizationId: string,
    runId: string,
    reason: string,
    force: boolean,
    userId: string,
  ): Promise<Run> {
    const run = await this.get(organizationId, runId);

    if (!run.deviceId) {
      // Nothing was ever dispatched, so there is no process to wind down and the run can end here.
      const cancelled = await this.runRepository.transition(run.id, run.state, 'cancelled');
      await this.broadcastState(cancelled ?? run, reason);

      return cancelled ?? run;
    }

    await this.commandDispatchService.issue({
      kind: 'agent.cancel',
      runId: run.id,
      organizationId: run.organizationId,
      projectId: run.projectId,
      userId,
      deviceId: run.deviceId,
      workspaceId: run.workspaceId,
      permission: run.permission,
      idempotencyKey: `${run.idempotencyKey}:cancel`,
      payload: { reason, force },
    });

    await this.auditService.record({
      organizationId,
      projectId: run.projectId,
      actorUserId: userId,
      action: 'run.cancel_requested',
      subjectType: 'run',
      subjectId: run.id,
      metadata: { reason, force },
    });

    const stopping = await this.runRepository.transition(run.id, run.state, 'stopping');
    await this.broadcastState(stopping ?? run, reason);

    return stopping ?? run;
  }

  /** Announces a run's state to everyone watching it and to the project board. */
  async broadcastState(run: Run, reason?: string): Promise<void> {
    const payload = {
      runId: run.id,
      projectId: run.projectId,
      state: run.state,
      deviceId: run.deviceId,
      ...(reason ? { reason } : {}),
    };

    for (const room of [roomForRun(run.id), roomForProject(run.projectId)]) {
      await this.outboxRepository.enqueue({
        organizationId: run.organizationId,
        targetKind: 'room',
        room,
        channel: CONSOLE_CHANNELS.runState,
        payload,
      });
    }
  }

  /**
   * Marks a run failed because the platform could not carry it, not because the agent did something wrong.
   * Used by the sweeps, which have no user to report to.
   */
  @Transactional()
  async failRun(run: Run, code: Parameters<typeof protocolError>[0], message: string): Promise<void> {
    const failed = await this.runRepository.transition(run.id, run.state, 'failed', {
      lastError: protocolError(code, message),
    });

    if (failed) {
      await this.broadcastState(failed, message);
    }
  }

  transitionState(runId: string, from: RunState, to: RunState): Promise<Run | null> {
    return this.runRepository.transition(runId, from, to);
  }
}
