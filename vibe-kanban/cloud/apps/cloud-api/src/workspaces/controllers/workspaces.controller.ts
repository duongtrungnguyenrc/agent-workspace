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
import { CreateWorkspaceDto } from '../dto/create-workspace.dto';
import { WorkspaceService } from '../services/workspace.service';
import type { AuthenticatedUser } from '../../common/types/authenticated-request.type';
import type { Workspace, WorkspaceWithBindings } from '../types/workspace.type';

@ApiTags('workspaces')
@ApiBearerAuth()
@UseGuards(OrganizationAccessGuard)
@Controller('organizations/:organizationId')
export class WorkspacesController {
  constructor(private readonly workspaceService: WorkspaceService) {}

  @Get('projects/:projectId/workspaces')
  @ApiOkResponse({ description: 'Workspaces registered against the project' })
  list(
    @Param('organizationId', ParseUUIDPipe) organizationId: string,
    @Param('projectId', ParseUUIDPipe) projectId: string,
  ): Promise<Workspace[]> {
    return this.workspaceService.list(organizationId, projectId);
  }

  @Post('projects/:projectId/workspaces')
  @RequireRole('developer')
  @ApiCreatedResponse({ description: 'Registered workspace identity, with no local path' })
  create(
    @Param('organizationId', ParseUUIDPipe) organizationId: string,
    @Param('projectId', ParseUUIDPipe) projectId: string,
    @Body() createWorkspaceDto: CreateWorkspaceDto,
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<Workspace> {
    return this.workspaceService.create({
      organizationId,
      projectId,
      displayName: createWorkspaceDto.displayName,
      remoteFingerprint: createWorkspaceDto.remoteFingerprint ?? null,
      defaultBranch: createWorkspaceDto.defaultBranch ?? null,
      createdBy: user.userId,
    });
  }

  @Get('workspaces/:workspaceId')
  @ApiOkResponse({ description: 'One workspace and the devices currently advertising it' })
  get(
    @Param('organizationId', ParseUUIDPipe) organizationId: string,
    @Param('workspaceId', ParseUUIDPipe) workspaceId: string,
  ): Promise<WorkspaceWithBindings> {
    return this.workspaceService.get(organizationId, workspaceId);
  }
}
