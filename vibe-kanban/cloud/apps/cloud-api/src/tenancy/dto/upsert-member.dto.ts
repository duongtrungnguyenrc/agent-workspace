import { ApiProperty } from '@nestjs/swagger';
import { IsEmail, IsIn } from 'class-validator';
import { ORGANIZATION_ROLES } from '../../common/types/organization-role.type';
import type { OrganizationRole } from '../../common/types/organization-role.type';

export class UpsertMemberDto {
  @ApiProperty()
  @IsEmail()
  email: string;

  @ApiProperty({ enum: ORGANIZATION_ROLES })
  @IsIn(ORGANIZATION_ROLES)
  role: OrganizationRole;
}
