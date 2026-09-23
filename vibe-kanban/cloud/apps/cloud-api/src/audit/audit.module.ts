import { Global, Module } from '@nestjs/common';
import { AuditRepository } from './repositories/audit.repository';
import { AuditService } from './services/audit.service';

/** Global because every module records actions and none of them should have to import the others to do it. */
@Global()
@Module({
  providers: [AuditService, AuditRepository],
  exports: [AuditService],
})
export class AuditModule {}
