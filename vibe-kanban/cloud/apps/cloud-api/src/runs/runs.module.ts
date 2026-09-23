import { Module } from '@nestjs/common';
import { WorkspacesModule } from '../workspaces/workspaces.module';
import { ApprovalsController } from './controllers/approvals.controller';
import { RunsController } from './controllers/runs.controller';
import { ApprovalRepository } from './repositories/approval.repository';
import { ExecutionLeaseRepository } from './repositories/execution-lease.repository';
import { RunCommandRepository } from './repositories/run-command.repository';
import { RunEventRepository } from './repositories/run-event.repository';
import { RunRepository } from './repositories/run.repository';
import { ApprovalService } from './services/approval.service';
import { CommandDispatchService } from './services/command-dispatch.service';
import { ExecutionSweepService } from './services/execution-sweep.service';
import { RunIngestService } from './services/run-ingest.service';
import { RunOrchestrationService } from './services/run-orchestration.service';

/**
 * Note what this module does not import: the realtime module.
 *
 * Commands and events leave here through the outbox, and the realtime dispatcher picks them up. That keeps the
 * dependency one-way — realtime knows about runs, runs know nothing about sockets — and it is also what makes
 * delivery survive a crash between committing a decision and announcing it.
 */
@Module({
  imports: [WorkspacesModule],
  controllers: [RunsController, ApprovalsController],
  providers: [
    RunOrchestrationService,
    RunIngestService,
    CommandDispatchService,
    ApprovalService,
    ExecutionSweepService,
    RunRepository,
    RunCommandRepository,
    RunEventRepository,
    ApprovalRepository,
    ExecutionLeaseRepository,
  ],
  exports: [RunIngestService, RunOrchestrationService, CommandDispatchService],
})
export class RunsModule {}
