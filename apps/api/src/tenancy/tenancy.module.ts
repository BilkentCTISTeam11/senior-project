import { Global, Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { TenantGuard } from './tenant.guard';
import { TenantService } from './tenant.service';

@Global()
@Module({
  providers: [TenantService, { provide: APP_GUARD, useClass: TenantGuard }],
  exports: [TenantService],
})
export class TenancyModule {}
