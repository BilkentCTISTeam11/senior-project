import { Global, Module } from '@nestjs/common';
import { AuditService } from './audit.service';

/** Global so decision endpoints outside the admin module (admin/reviews) record through the same service. */
@Global()
@Module({
  providers: [AuditService],
  exports: [AuditService],
})
export class AuditModule {}
