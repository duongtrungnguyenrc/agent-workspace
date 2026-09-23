import { Injectable, NotFoundException } from '@nestjs/common';
import { Transactional } from '@nestplatform/transactional';
import { AuditService } from '../../audit/services/audit.service';
import { ProjectRepository } from '../../tenancy/repositories/project.repository';
import { WorkspaceRepository } from '../repositories/workspace.repository';
import type {
  CreateWorkspaceCommand,
  Workspace,
  WorkspaceWithBindings,
} from '../types/workspace.type';

@Injectable()
export class WorkspaceService {
  constructor(
    private readonly workspaceRepository: WorkspaceRepository,
    private readonly projectRepository: ProjectRepository,
    private readonly auditService: AuditService,
  ) {}

  @Transactional()
  async create(command: CreateWorkspaceCommand): Promise<Workspace> {
    // Checking the project inside the same tenant is what stops a caller with a valid organization from
    // attaching a workspace to someone else's project by supplying its identifier.
    const project = await this.projectRepository.findById(
      command.organizationId,
      command.projectId,
    );

    if (!project) {
      throw new NotFoundException('Project not found');
    }

    const workspace = await this.workspaceRepository.create(command);

    await this.auditService.record({
      organizationId: command.organizationId,
      projectId: command.projectId,
      actorUserId: command.createdBy,
      action: 'workspace.registered',
      subjectType: 'workspace',
      subjectId: workspace.id,
      metadata: { displayName: workspace.displayName },
    });

    return workspace;
  }

  list(organizationId: string, projectId: string): Promise<Workspace[]> {
    return this.workspaceRepository.listForProject(organizationId, projectId);
  }

  async get(organizationId: string, workspaceId: string): Promise<WorkspaceWithBindings> {
    const workspace = await this.workspaceRepository.findById(organizationId, workspaceId);

    if (!workspace) {
      throw new NotFoundException('Workspace not found');
    }

    return {
      ...workspace,
      bindings: await this.workspaceRepository.listBindings(workspaceId),
    };
  }
}
