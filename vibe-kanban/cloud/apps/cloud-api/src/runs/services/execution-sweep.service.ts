import { Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { Transactional } from '@nestplatform/transactional';
import { ExecutionLeaseRepository } from '../repositories/execution-lease.repository';
import { RunCommandRepository } from '../repositories/run-command.repository';
import { RunRepository } from '../repositories/run.repository';
import { RunOrchestrationService } from './run-orchestration.service';

/**
 * The janitor.
 *
 * Everything in the control plane is written so that a crash leaves a recoverable mess rather than a corrupt
 * one; this is what comes along afterwards and recovers it. Commands that outlived their window are expired,
 * leases whose holder stopped heartbeating are released, and a run whose lease is gone is failed rather than
 * left to sit forever in a state nobody is advancing.
 */
@Injectable()
export class ExecutionSweepService {
  private readonly logger = new Logger(ExecutionSweepService.name);

  constructor(
    private readonly runCommandRepository: RunCommandRepository,
    private readonly leaseRepository: ExecutionLeaseRepository,
    private readonly runRepository: RunRepository,
    private readonly orchestrationService: RunOrchestrationService,
  ) {}

  @Cron(CronExpression.EVERY_30_SECONDS)
  async sweep(): Promise<void> {
    try {
      await this.expireCommands();
      await this.expireLeases();
    } catch (error) {
      this.logger.error(
        'sweep failed',
        error instanceof Error ? error.stack : String(error),
      );
    }
  }

  @Transactional()
  async expireCommands(): Promise<number> {
    const expired = await this.runCommandRepository.expireOverdue();

    if (expired > 0) {
      this.logger.warn(`expired ${expired} command(s) past their delivery window`);
    }

    return expired;
  }

  @Transactional()
  async expireLeases(): Promise<number> {
    const expired = await this.leaseRepository.expireOverdue();

    for (const { runId } of expired) {
      const run = await this.runRepository.findByIdUnscoped(runId);

      if (!run) {
        continue;
      }

      await this.orchestrationService.failRun(
        run,
        'lease_lost',
        'the worker holding this run stopped reporting',
      );
    }

    if (expired.length > 0) {
      this.logger.warn(`released ${expired.length} expired lease(s)`);
    }

    return expired.length;
  }
}
