import { Module } from '@nestjs/common';
import { DevicesController } from './controllers/devices.controller';
import { DeviceRepository } from './repositories/device.repository';
import { DeviceService } from './services/device.service';

@Module({
  controllers: [DevicesController],
  providers: [DeviceService, DeviceRepository],
  exports: [DeviceRepository, DeviceService],
})
export class DevicesModule {}
