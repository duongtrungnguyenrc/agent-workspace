import {
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Post,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiCreatedResponse, ApiOkResponse, ApiTags } from '@nestjs/swagger';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { RequireRole } from '../../common/decorators/require-role.decorator';
import { OrganizationAccessGuard } from '../../common/guards/organization-access.guard';
import { EnrollDeviceDto } from '../dto/enroll-device.dto';
import { RevokeDeviceDto } from '../dto/revoke-device.dto';
import { DeviceService } from '../services/device.service';
import type { AuthenticatedUser } from '../../common/types/authenticated-request.type';
import type { Device, DeviceEnrollment } from '../types/device.type';

@ApiTags('devices')
@ApiBearerAuth()
@UseGuards(OrganizationAccessGuard)
@Controller('organizations/:organizationId/devices')
export class DevicesController {
  constructor(private readonly deviceService: DeviceService) {}

  @Get()
  @ApiOkResponse({ description: 'Devices enrolled in the organization' })
  list(@Param('organizationId', ParseUUIDPipe) organizationId: string): Promise<Device[]> {
    return this.deviceService.list(organizationId);
  }

  @Post()
  @RequireRole('developer')
  @ApiCreatedResponse({ description: 'Enrolled device, its one-time token, and the cloud signing key' })
  enroll(
    @Param('organizationId', ParseUUIDPipe) organizationId: string,
    @Body() enrollDeviceDto: EnrollDeviceDto,
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<DeviceEnrollment> {
    return this.deviceService.enroll({
      organizationId,
      userId: user.userId,
      name: enrollDeviceDto.name,
      platform: enrollDeviceDto.platform,
      appVersion: enrollDeviceDto.appVersion,
      publicKey: enrollDeviceDto.publicKey,
      capabilities: enrollDeviceDto.capabilities,
    });
  }

  @Get(':deviceId')
  @ApiOkResponse({ description: 'One device' })
  get(
    @Param('organizationId', ParseUUIDPipe) organizationId: string,
    @Param('deviceId', ParseUUIDPipe) deviceId: string,
  ): Promise<Device> {
    return this.deviceService.get(organizationId, deviceId);
  }

  @Post(':deviceId/revoke')
  @RequireRole('admin')
  @ApiOkResponse({ description: 'Device after revocation' })
  revoke(
    @Param('organizationId', ParseUUIDPipe) organizationId: string,
    @Param('deviceId', ParseUUIDPipe) deviceId: string,
    @Body() revokeDeviceDto: RevokeDeviceDto,
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<Device> {
    return this.deviceService.revoke(
      organizationId,
      deviceId,
      revokeDeviceDto.reason ?? 'revoked by an administrator',
      user.userId,
    );
  }

  @Post(':deviceId/credentials')
  @RequireRole('developer')
  @ApiCreatedResponse({ description: 'A fresh device token' })
  rotateCredential(
    @Param('organizationId', ParseUUIDPipe) organizationId: string,
    @Param('deviceId', ParseUUIDPipe) deviceId: string,
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<{ deviceToken: string }> {
    return this.deviceService.rotateCredential(organizationId, deviceId, user.userId);
  }
}
