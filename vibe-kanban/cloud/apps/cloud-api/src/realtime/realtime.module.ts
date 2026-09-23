import { Module } from '@nestjs/common';
import { DevicesModule } from '../devices/devices.module';
import { RunsModule } from '../runs/runs.module';
import { WorkspacesModule } from '../workspaces/workspaces.module';
import { ConsoleGateway } from './gateways/console.gateway';
import { DeviceGateway } from './gateways/device.gateway';
import { DeviceSessionService } from './services/device-session.service';
import { OutboxDispatchService } from './services/outbox-dispatch.service';
import { RealtimeRegistryService } from './services/realtime-registry.service';
import { RunRepository } from '../runs/repositories/run.repository';

/**
 * Realtime depends on runs and devices; neither depends on realtime. That one-way arrow is what the outbox buys,
 * and it is why there is no `forwardRef` anywhere in this application.
 */
@Module({
  imports: [DevicesModule, RunsModule, WorkspacesModule],
  providers: [
    DeviceGateway,
    ConsoleGateway,
    DeviceSessionService,
    RealtimeRegistryService,
    OutboxDispatchService,
    RunRepository,
  ],
  exports: [RealtimeRegistryService],
})
export class RealtimeModule {}
