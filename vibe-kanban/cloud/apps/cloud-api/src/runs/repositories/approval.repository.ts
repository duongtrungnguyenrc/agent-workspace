import { Inject, Injectable } from '@nestjs/common';
import { Pool } from 'pg';
import type { Approval, ApprovalRow, CreateApprovalCommand } from '../types/approval.type';
import { mapApprovalRow } from '../utils/approval.mapper';
import { planRevision } from '../utils/plan-revision.util';

const APPROVAL_COLUMNS = `
  id::text,
  organization_id::text,
  project_id::text,
  plan_revision,
  plan_text,
  requested_permission,
  state,
  requested_by::text,
  decided_by::text,
  decided_at,
  decision_note,
  created_at,
  updated_at
`;

@Injectable()
export class ApprovalRepository {
  constructor(@Inject(Pool) private readonly pool: Pool) {}

  async create(command: CreateApprovalCommand): Promise<Approval> {
    const result = await this.pool.query<ApprovalRow>(
      `
        INSERT INTO approvals (
          organization_id, project_id, plan_revision, plan_text, requested_permission, requested_by
        )
        VALUES ($1, $2, $3, $4, $5::jsonb, $6)
        RETURNING ${APPROVAL_COLUMNS}
      `,
      [
        command.organizationId,
        command.projectId,
        planRevision(command.planText),
        command.planText,
        JSON.stringify(command.requestedPermission),
        command.requestedBy,
      ],
    );

    return mapApprovalRow(result.rows[0]);
  }

  async findById(organizationId: string, approvalId: string): Promise<Approval | null> {
    const result = await this.pool.query<ApprovalRow>(
      `
        SELECT ${APPROVAL_COLUMNS}
        FROM approvals
        WHERE organization_id = $1 AND id = $2
      `,
      [organizationId, approvalId],
    );

    const row = result.rows[0];

    return row ? mapApprovalRow(row) : null;
  }

  async listForProject(organizationId: string, projectId: string): Promise<Approval[]> {
    const result = await this.pool.query<ApprovalRow>(
      `
        SELECT ${APPROVAL_COLUMNS}
        FROM approvals
        WHERE organization_id = $1 AND project_id = $2
        ORDER BY created_at DESC
        LIMIT 200
      `,
      [organizationId, projectId],
    );

    return result.rows.map(mapApprovalRow);
  }

  /**
   * Records a decision, and only on an approval still awaiting one.
   *
   * The `state = 'pending'` predicate is what stops two reviewers from both deciding, and stops a decision from
   * landing on an approval that was invalidated in the meantime.
   */
  async decide(
    organizationId: string,
    approvalId: string,
    state: 'approved' | 'rejected',
    decidedBy: string,
    note: string | null,
  ): Promise<Approval | null> {
    const result = await this.pool.query<ApprovalRow>(
      `
        UPDATE approvals
        SET state = $3, decided_by = $4, decided_at = now(), decision_note = $5, updated_at = now()
        WHERE organization_id = $1 AND id = $2 AND state = 'pending'
        RETURNING ${APPROVAL_COLUMNS}
      `,
      [organizationId, approvalId, state, decidedBy, note],
    );

    const row = result.rows[0];

    return row ? mapApprovalRow(row) : null;
  }

  /**
   * Withdraws an approval whose subject changed underneath it.
   *
   * Invalidation is separate from rejection on purpose: rejection is a person saying no, invalidation is the
   * system saying the question is no longer the one that was answered.
   */
  async invalidate(approvalId: string, reason: string): Promise<void> {
    await this.pool.query(
      `
        UPDATE approvals
        SET state = 'invalidated', decision_note = $2, updated_at = now()
        WHERE id = $1 AND state IN ('pending', 'approved')
      `,
      [approvalId, reason],
    );
  }
}
