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
import { CreateProjectDto } from '../dto/create-project.dto';
import { ProjectService } from '../services/project.service';
import type { AuthenticatedUser } from '../../common/types/authenticated-request.type';
import type { Project } from '../types/project.type';

@ApiTags('projects')
@ApiBearerAuth()
@UseGuards(OrganizationAccessGuard)
@Controller('organizations/:organizationId/projects')
export class ProjectsController {
  constructor(private readonly projectService: ProjectService) {}

  @Get()
  @ApiOkResponse({ description: 'Projects in the organization' })
  list(@Param('organizationId', ParseUUIDPipe) organizationId: string): Promise<Project[]> {
    return this.projectService.list(organizationId);
  }

  @Post()
  @RequireRole('admin')
  @ApiCreatedResponse({ description: 'Created project' })
  create(
    @Param('organizationId', ParseUUIDPipe) organizationId: string,
    @Body() createProjectDto: CreateProjectDto,
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<Project> {
    return this.projectService.create(
      organizationId,
      createProjectDto.name,
      createProjectDto.slug,
      createProjectDto.description ?? '',
      user.userId,
    );
  }

  @Get(':projectId')
  @ApiOkResponse({ description: 'One project' })
  get(
    @Param('organizationId', ParseUUIDPipe) organizationId: string,
    @Param('projectId', ParseUUIDPipe) projectId: string,
  ): Promise<Project> {
    return this.projectService.get(organizationId, projectId);
  }
}
