import { READ_ONLY_SCOPE, ProtocolViolation } from '@vibe-kanban-cloud/contracts';
import type { PermissionScope } from '@vibe-kanban-cloud/contracts';
import { AuditService } from '../../audit/services/audit.service';
import { ApprovalRepository } from '../repositories/approval.repository';
import { ApprovalService } from './approval.service';
import { planRevision } from '../utils/plan-revision.util';
import type { Approval } from '../types/approval.type';

const PLAN = 'Step 1: read the ticket.\nStep 2: propose a patch.';

const approvalFixture = (overrides: Partial<Approval> = {}): Approval => ({
  id: '0f3f3c44-2b3a-4a53-9cf5-1a5e2f2b9d11',
  organizationId: 'a1f0f8dc-5e2a-4e2f-9d3a-0e2b1c4d5e6f',
  projectId: 'b2e1f9ed-6f3b-4f30-8e4b-1f3c2d5e6f70',
  planRevision: planRevision(PLAN),
  planText: PLAN,
  requestedPermission: { ...READ_ONLY_SCOPE, mode: 'workspace-write' },
  state: 'approved',
  requestedBy: 'c3d2e0fe-7a4c-4a41-9f5c-2a4d3e6f7081',
  decidedBy: 'c3d2e0fe-7a4c-4a41-9f5c-2a4d3e6f7081',
  decidedAt: '2026-09-23T09:00:00.000Z',
  decisionNote: null,
  createdAt: '2026-09-23T08:00:00.000Z',
  updatedAt: '2026-09-23T09:00:00.000Z',
  ...overrides,
});

describe('ApprovalService.bindingFor', () => {
  let repository: jest.Mocked<ApprovalRepository>;
  let service: ApprovalService;

  const organizationId = approvalFixture().organizationId;
  const projectId = approvalFixture().projectId;

  beforeEach(() => {
    repository = {
      create: jest.fn(),
      findById: jest.fn(),
      listForProject: jest.fn(),
      decide: jest.fn(),
      invalidate: jest.fn(),
    } as unknown as jest.Mocked<ApprovalRepository>;

    service = new ApprovalService(repository, {
      record: jest.fn(),
      list: jest.fn(),
    } as unknown as AuditService);
  });

  const WRITE_SCOPE: PermissionScope = { ...READ_ONLY_SCOPE, mode: 'workspace-write' };

  const bind = (permission: PermissionScope = WRITE_SCOPE) =>
    service.bindingFor(organizationId, projectId, approvalFixture().id, permission);

  it('binds an approved plan whose text still matches its revision', async () => {
    repository.findById.mockResolvedValue(approvalFixture());

    await expect(bind()).resolves.toMatchObject({
      approvalId: approvalFixture().id,
      planRevision: planRevision(PLAN),
    });
  });

  it('refuses an approval that was never decided', async () => {
    repository.findById.mockResolvedValue(approvalFixture({ state: 'pending' }));

    await expect(bind()).rejects.toMatchObject({ code: 'approval_required' });
  });

  it('refuses and invalidates an approval whose plan text drifted', async () => {
    repository.findById.mockResolvedValue(
      approvalFixture({ planText: `${PLAN}\nStep 3: push to production.` }),
    );

    await expect(bind()).rejects.toMatchObject({ code: 'approval_stale' });
    expect(repository.invalidate).toHaveBeenCalledWith(
      approvalFixture().id,
      expect.stringContaining('no longer matches'),
    );
  });

  it('refuses a run asking for more authority than was granted', async () => {
    repository.findById.mockResolvedValue(approvalFixture());

    await expect(
      bind({ ...READ_ONLY_SCOPE, mode: 'full-workspace', secrets: true }),
    ).rejects.toMatchObject({ code: 'approval_stale' });
  });

  it('allows a run asking for less authority than was granted', async () => {
    repository.findById.mockResolvedValue(approvalFixture());

    await expect(bind(READ_ONLY_SCOPE)).resolves.toMatchObject({
      approvalId: approvalFixture().id,
    });
  });

  it('refuses an approval belonging to another project', async () => {
    repository.findById.mockResolvedValue(
      approvalFixture({ projectId: 'd4c3b2a1-8b5d-4b52-8a6d-3b5e4f708192' }),
    );

    await expect(bind()).rejects.toMatchObject({ code: 'tenant_mismatch' });
  });

  it('reports a missing approval rather than binding nothing', async () => {
    repository.findById.mockResolvedValue(null);

    await expect(bind()).rejects.toBeInstanceOf(Error);
  });

  it('raises a protocol violation, so the HTTP layer maps it to a status', async () => {
    repository.findById.mockResolvedValue(approvalFixture({ state: 'rejected' }));

    await expect(bind()).rejects.toBeInstanceOf(ProtocolViolation);
  });
});

describe('planRevision', () => {
  it('ignores trailing whitespace so re-indenting does not invalidate a decision', () => {
    expect(planRevision('step one  \nstep two\n\n')).toBe(planRevision('step one\nstep two'));
  });

  it('changes when a word changes', () => {
    expect(planRevision('delete the row')).not.toBe(planRevision('delete the rows'));
  });

  it('treats Windows and Unix line endings as the same plan', () => {
    expect(planRevision('a\r\nb')).toBe(planRevision('a\nb'));
  });
});
