import { Injectable, Logger } from '@nestjs/common';
import { redact } from '@vibe-kanban-cloud/contracts';
import { AuditRepository } from '../repositories/audit.repository';
import type { AuditEvent, RecordAuditCommand } from '../types/audit-event.type';

const DEFAULT_LIMIT = 200;

@Injectable()
export class AuditService {
  private readonly logger = new Logger(AuditService.name);

  constructor(private readonly auditRepository: AuditRepository) {}

  /**
   * Writes the record, and never lets a failure to write one take down the action it was describing.
   *
   * That is a deliberate trade. An audit gap is a real problem, but a control plane that refuses to cancel a
   * runaway agent because its audit insert failed is a worse one. The failure is logged loudly so the gap is
   * visible rather than silent.
   */
  async record(command: RecordAuditCommand): Promise<void> {
    try {
      await this.auditRepository.record({
        ...command,
        metadata: redact(command.metadata ?? {}),
      });
    } catch (error) {
      this.logger.error(
        `audit write failed for ${command.action}`,
        error instanceof Error ? error.stack : String(error),
      );
    }
  }

  list(organizationId: string, limit = DEFAULT_LIMIT): Promise<AuditEvent[]> {
    return this.auditRepository.list(organizationId, Math.min(limit, 1_000));
  }
}
