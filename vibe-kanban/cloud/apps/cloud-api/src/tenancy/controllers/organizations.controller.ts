import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiCreatedResponse, ApiOkResponse, ApiTags } from '@nestjs/swagger';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { RequireRole } from '../../common/decorators/require-role.decorator';
import { OrganizationAccessGuard } from '../../common/guards/organization-access.guard';
import { CreateOrganizationDto } from '../dto/create-organization.dto';
import { UpsertMemberDto } from '../dto/upsert-member.dto';
import { OrganizationService } from '../services/organization.service';
import type { AuthenticatedUser } from '../../common/types/authenticated-request.type';
import type { Membership } from '../types/membership.type';
import type { Organization, OrganizationSummary } from '../types/organization.type';

@ApiTags('organizations')
@ApiBearerAuth()
@Controller('organizations')
export class OrganizationsController {
  constructor(private readonly organizationService: OrganizationService) {}

  @Get()
  @ApiOkResponse({ description: 'Organizations the caller belongs to' })
  list(@CurrentUser() user: AuthenticatedUser): Promise<OrganizationSummary[]> {
    return this.organizationService.listForUser(user.userId);
  }

  @Post()
  @ApiCreatedResponse({ description: 'Created organization, owned by the caller' })
  create(
    @Body() createOrganizationDto: CreateOrganizationDto,
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<Organization> {
    return this.organizationService.create(
      createOrganizationDto.name,
      createOrganizationDto.slug,
      user.userId,
    );
  }

  @Get(':organizationId')
  @UseGuards(OrganizationAccessGuard)
  @ApiOkResponse({ description: 'One organization' })
  get(
    @Param('organizationId', ParseUUIDPipe) organizationId: string,
  ): Promise<Organization> {
    return this.organizationService.get(organizationId);
  }

  @Get(':organizationId/members')
  @UseGuards(OrganizationAccessGuard)
  @ApiOkResponse({ description: 'Organization members' })
  listMembers(
    @Param('organizationId', ParseUUIDPipe) organizationId: string,
  ): Promise<Membership[]> {
    return this.organizationService.listMembers(organizationId);
  }

  @Put(':organizationId/members')
  @UseGuards(OrganizationAccessGuard)
  @RequireRole('admin')
  @ApiOkResponse({ description: 'Members after the change' })
  upsertMember(
    @Param('organizationId', ParseUUIDPipe) organizationId: string,
    @Body() upsertMemberDto: UpsertMemberDto,
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<Membership[]> {
    return this.organizationService.upsertMember(
      organizationId,
      upsertMemberDto.email,
      upsertMemberDto.role,
      user.userId,
    );
  }

  @Delete(':organizationId/members/:userId')
  @UseGuards(OrganizationAccessGuard)
  @RequireRole('admin')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOkResponse({ description: 'Membership removed' })
  removeMember(
    @Param('organizationId', ParseUUIDPipe) organizationId: string,
    @Param('userId', ParseUUIDPipe) userId: string,
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<void> {
    return this.organizationService.removeMember(organizationId, userId, user.userId);
  }
}
