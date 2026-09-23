import { ApiProperty } from '@nestjs/swagger';
import { IsBoolean, IsIn } from 'class-validator';
import {
  APPROVAL_MODES,
  NETWORK_MODES,
  PERMISSION_MODES,
} from '@vibe-kanban-cloud/contracts';
import type {
  ApprovalMode,
  NetworkMode,
  PermissionMode,
} from '@vibe-kanban-cloud/contracts';

/**
 * The authority a run asks for, as a request body.
 *
 * It mirrors `PermissionScope` from the contracts package field for field. Keeping a DTO rather than accepting
 * the shared type directly is what lets `forbidNonWhitelisted` reject an unknown field instead of quietly
 * ignoring it — which matters most precisely here, where an ignored field would be an ignored restriction.
 */
export class PermissionScopeDto {
  @ApiProperty({ enum: PERMISSION_MODES })
  @IsIn(PERMISSION_MODES)
  mode: PermissionMode;

  @ApiProperty({ enum: NETWORK_MODES })
  @IsIn(NETWORK_MODES)
  network: NetworkMode;

  @ApiProperty({ enum: APPROVAL_MODES })
  @IsIn(APPROVAL_MODES)
  approval: ApprovalMode;

  @ApiProperty({ description: 'Whether the run may read cloud-managed provider credentials' })
  @IsBoolean()
  secrets: boolean;
}
