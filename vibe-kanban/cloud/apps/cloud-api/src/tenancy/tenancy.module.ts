import { Global, Module } from '@nestjs/common';
import { IdentityModule } from '../identity/identity.module';
import { OrganizationsController } from './controllers/organizations.controller';
import { ProjectsController } from './controllers/projects.controller';
import { MembershipRepository } from './repositories/membership.repository';
import { OrganizationRepository } from './repositories/organization.repository';
import { ProjectRepository } from './repositories/project.repository';
import { OrganizationService } from './services/organization.service';
import { ProjectService } from './services/project.service';

/**
 * Global because `OrganizationAccessGuard` runs in front of nearly every controller in the application and needs
 * `MembershipRepository`. Exporting the repositories rather than the services keeps that dependency narrow: other
 * modules get to check tenancy and read projects, not to mutate memberships behind the service's rules.
 */
@Global()
@Module({
  imports: [IdentityModule],
  controllers: [OrganizationsController, ProjectsController],
  providers: [
    OrganizationService,
    ProjectService,
    OrganizationRepository,
    MembershipRepository,
    ProjectRepository,
  ],
  exports: [MembershipRepository, ProjectRepository, ProjectService],
})
export class TenancyModule {}
