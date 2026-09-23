import { Injectable, NotFoundException } from '@nestjs/common';
import { Transactional } from '@nestplatform/transactional';
import {
  isPermissionEscalation,
  ProtocolViolation,
  scopesEqual,
} from '@vibe-kanban-cloud/contracts';
import type { ApprovalBinding, PermissionScope } from '@vibe-kanban-cloud/contracts';
import { AuditService } from '../../audit/services/audit.service';
import { ApprovalRepository } from '../repositories/approval.repository';
import type { Approval, CreateApprovalCommand } from '../types/approval.type';
import { planRevision } from '../utils/plan-revision.util';

@Injectable()
export class ApprovalService {
  constructor(
    private readonly approvalRepository: ApprovalRepository,
    private readonly auditService: AuditService,
  ) {}

  @Transactional()
  async request(command: CreateApprovalCommand): Promise<Approval> {
    const approval = await this.approvalRepository.create(command);

    await this.auditService.record({
      organizationId: command.organizationId,
      projectId: command.projectId,
      actorUserId: command.requestedBy,
      action: 'approval.requested',
      subjectType: 'approval',
      subjectId: approval.id,
      metadata: {
        planRevision: approval.planRevision,
        permission: command.requestedPermission,
      },
    });

    return approval;
  }

  list(organizationId: string, projectId: string): Promise<Approval[]> {
    return this.approvalRepository.listForProject(organizationId, projectId);
  }

  async get(organizationId: string, approvalId: string): Promise<Approval> {
    const approval = await this.approvalRepository.findById(organizationId, approvalId);

    if (!approval) {
      throw new NotFoundException('Approval not found');
    }

    return approval;
  }

  @Transactional()
  async decide(
    organizationId: string,
    approvalId: string,
    state: 'approved' | 'rejected',
    decidedBy: string,
    note: string | null,
  ): Promise<Approval> {
    const approval = await this.approvalRepository.decide(
      organizationId,
      approvalId,
      state,
      decidedBy,
      note,
    );

    if (!approval) {
      throw new ProtocolViolation(
        'approval_stale',
        'that approval has already been decided or is no longer valid',
      );
    }

    await this.auditService.record({
      organizationId,
      projectId: approval.projectId,
      actorUserId: decidedBy,
      action: `approval.${state}`,
      subjectType: 'approval',
      subjectId: approval.id,
      metadata: { planRevision: approval.planRevision },
    });

    return approval;
  }

  /**
   * Turns a stored approval into the binding a command may carry, refusing every way an approval can be stale.
   *
   * There are four of them and all four have bitten real systems: the decision was never made, the plan text
   * moved on from what was approved, the run wants more authority than was granted, or the approval belongs to
   * another project. Each is checked explicitly rather than folded into one vague "invalid approval".
   */
  async bindingFor(
    organizationId: string,
    projectId: string,
    approvalId: string,
    requestedPermission: PermissionScope,
  ): Promise<ApprovalBinding> {
    const approval = await this.get(organizationId, approvalId);

    if (approval.projectId !== projectId) {
      throw new ProtocolViolation(
        'tenant_mismatch',
        'that approval belongs to a different project',
      );
    }

    if (approval.state !== 'approved') {
      throw new ProtocolViolation(
        'approval_required',
        `the plan is ${approval.state}, so it cannot authorize a run`,
      );
    }

    if (planRevision(approval.planText) !== approval.planRevision) {
      await this.approvalRepository.invalidate(
        approval.id,
        'the approved plan text no longer matches its revision',
      );

      throw new ProtocolViolation(
        'approval_stale',
        'the approved plan changed after it was approved',
      );
    }

    if (
      !scopesEqual(approval.requestedPermission, requestedPermission) &&
      isPermissionEscalation(approval.requestedPermission, requestedPermission)
    ) {
      throw new ProtocolViolation(
        'approval_stale',
        'the run asks for more authority than the approval granted',
      );
    }

    return {
      approvalId: approval.id,
      planRevision: approval.planRevision,
      approvedBy: approval.decidedBy ?? approval.requestedBy,
      approvedAt: approval.decidedAt ?? approval.createdAt,
    };
  }
}
