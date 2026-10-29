import { Module } from '@nestjs/common';
import { CatalogModule } from '../catalog/catalog.module';
import { AppConfigService } from '../config/app-config.service';
import { AiClient } from './ai.client';
import { AI_LEASE_STORE, AiLeaseService, RedisLeaseStore } from './ai-lease.service';
import { AiUsageService } from './ai-usage.service';
import { CandidateQueryService } from './candidate-query.service';

@Module({
  imports: [CatalogModule],
  providers: [
    AiClient, AiUsageService, AiLeaseService, CandidateQueryService,
    { provide: AI_LEASE_STORE, inject: [AppConfigService], useFactory: (config: AppConfigService) => new RedisLeaseStore(config.redisUrl) },
  ],
  exports: [AiClient, AiLeaseService, CandidateQueryService],
})
export class AiModule {}
