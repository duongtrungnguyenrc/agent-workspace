import { ApiProperty } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsNotEmpty, IsString, MaxLength, ValidateNested } from 'class-validator';
import { PermissionScopeDto } from './permission-scope.dto';

export class CreateApprovalDto {
  @ApiProperty({ description: 'The plan text this decision will be bound to' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(100_000)
  planText: string;

  @ApiProperty({ type: PermissionScopeDto })
  @ValidateNested()
  @Type(() => PermissionScopeDto)
  requestedPermission: PermissionScopeDto;
}
