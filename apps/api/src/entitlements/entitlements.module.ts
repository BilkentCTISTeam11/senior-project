import { Global, Module } from '@nestjs/common';
import { CreditsService } from '../billing/credits.service';
import { EntitlementsService } from './entitlements.service';

@Global()
@Module({
  providers: [EntitlementsService, CreditsService],
  exports: [EntitlementsService, CreditsService],
})
export class EntitlementsModule {}
