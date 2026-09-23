import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { Transactional } from '@nestplatform/transactional';
import { AuditService } from '../../audit/services/audit.service';
import { ProjectRepository } from '../repositories/project.repository';
import type { Project } from '../types/project.type';
import { toSlug } from '../utils/slug.util';

@Injectable()
export class ProjectService {
  constructor(
    private readonly projectRepository: ProjectRepository,
    private readonly auditService: AuditService,
  ) {}

  @Transactional()
  async create(
    organizationId: string,
    name: string,
    slug: string | undefined,
    description: string,
    createdBy: string,
  ): Promise<Project> {
    const resolvedSlug = slug ?? toSlug(name);

    if (!resolvedSlug) {
      throw new BadRequestException('The project name produced an empty slug');
    }

    const project = await this.projectRepository.create({
      organizationId,
      name,
      slug: resolvedSlug,
      description,
      createdBy,
    });

    await this.auditService.record({
      organizationId,
      projectId: project.id,
      actorUserId: createdBy,
      action: 'project.created',
      subjectType: 'project',
      subjectId: project.id,
      metadata: { slug: project.slug },
    });

    return project;
  }

  list(organizationId: string): Promise<Project[]> {
    return this.projectRepository.list(organizationId);
  }

  async get(organizationId: string, projectId: string): Promise<Project> {
    const project = await this.projectRepository.findById(organizationId, projectId);

    if (!project) {
      throw new NotFoundException('Project not found');
    }

    return project;
  }

  @Transactional()
  async setArchived(
    organizationId: string,
    projectId: string,
    archived: boolean,
    actorUserId: string,
  ): Promise<Project> {
    const project = await this.projectRepository.setArchived(
      organizationId,
      projectId,
      archived,
    );

    if (!project) {
      throw new NotFoundException('Project not found');
    }

    await this.auditService.record({
      organizationId,
      projectId,
      actorUserId,
      action: archived ? 'project.archived' : 'project.restored',
      subjectType: 'project',
      subjectId: projectId,
    });

    return project;
  }
}
