import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsIn,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  Matches,
  ValidateNested,
} from 'class-validator';
import { PermissionScopeDto } from './permission-scope.dto';
import type { RunRuntime } from '../types/run.type';

const RUNTIMES: RunRuntime[] = ['codex', 'claude-code', 'echo'];

/** Rejects anything that could name a place on the device's disk. The connector resolves paths, callers do not. */
const WORKSPACE_RELATIVE = /^(?!\/|[A-Za-z]:[\\/]|\\\\)(?!.*(?:^|[\\/])\.\.(?:[\\/]|$)).+$/;

export class CreateRunDto {
  @ApiProperty()
  @IsUUID()
  workspaceId: string;

  @ApiProperty({ enum: RUNTIMES })
  @IsIn(RUNTIMES)
  runtime: RunRuntime;

  @ApiProperty()
  @IsString()
  @IsNotEmpty()
  @MaxLength(32_000)
  prompt: string;

  @ApiProperty({ type: PermissionScopeDto })
  @ValidateNested()
  @Type(() => PermissionScopeDto)
  permission: PermissionScopeDto;

  @ApiPropertyOptional({ description: 'Required for any run above read-only' })
  @IsOptional()
  @IsUUID()
  approvalId?: string;

  @ApiPropertyOptional({
    description: 'Stable across retries of the same intent; generated when omitted',
  })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  idempotencyKey?: string;

  @ApiPropertyOptional({ description: 'Workspace-relative instruction files' })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(32)
  @IsString({ each: true })
  @Matches(WORKSPACE_RELATIVE, {
    each: true,
    message: 'instructionFiles must be workspace-relative',
  })
  instructionFiles?: string[];

  @ApiPropertyOptional()
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(32)
  @IsString({ each: true })
  @MaxLength(120, { each: true })
  skills?: string[];
}
