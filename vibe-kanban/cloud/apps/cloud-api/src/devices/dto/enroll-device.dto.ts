import { ApiProperty } from '@nestjs/swagger';
import { ArrayMaxSize, IsArray, IsIn, IsString, Matches, MaxLength, MinLength } from 'class-validator';
import { DEVICE_CAPABILITIES, DEVICE_PLATFORMS } from '@vibe-kanban-cloud/contracts';
import type { DeviceCapability, DevicePlatform } from '@vibe-kanban-cloud/contracts';

export class EnrollDeviceDto {
  @ApiProperty({ description: 'Human-readable name shown in the device list' })
  @IsString()
  @MinLength(1)
  @MaxLength(120)
  name: string;

  @ApiProperty({ enum: DEVICE_PLATFORMS })
  @IsIn(DEVICE_PLATFORMS)
  platform: DevicePlatform;

  @ApiProperty({ example: '0.1.0' })
  @IsString()
  @Matches(/^\d+\.\d+\.\d+(?:[-+].+)?$/, { message: 'appVersion must be a dotted version' })
  appVersion: string;

  @ApiProperty({ description: 'PEM ed25519 public key generated on the device' })
  @IsString()
  @Matches(/^-----BEGIN PUBLIC KEY-----[\s\S]+-----END PUBLIC KEY-----\s*$/, {
    message: 'publicKey must be a PEM-encoded public key',
  })
  @MaxLength(4_096)
  publicKey: string;

  @ApiProperty({ enum: DEVICE_CAPABILITIES, isArray: true })
  @IsArray()
  @ArrayMaxSize(32)
  @IsIn(DEVICE_CAPABILITIES, { each: true })
  capabilities: DeviceCapability[];
}
