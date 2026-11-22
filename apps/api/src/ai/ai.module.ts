import { Logger, Module } from '@nestjs/common';
import { CatalogModule } from '../catalog/catalog.module';
import { ProductsService } from '../catalog/products.service';
import { AppConfigService } from '../config/app-config.service';
import { RateLimitModule } from '../rate-limit/rate-limit.module';
import { DesignsService } from '../rooms/designs.service';
import { RoomsModule } from '../rooms/rooms.module';
import { AiClient } from './ai.client';
import { AI_LEASE_STORE, AiLeaseService, RedisLeaseStore } from './ai-lease.service';
import { AiUserThrottlerGuard } from './ai-throttle.guard';
import { AiUsageService } from './ai-usage.service';
import { AiUserLimitsService } from './ai-user-limits.service';
import { CandidateQueryService } from './candidate-query.service';
import { createLayoutCaptureObserver } from './propose/layout-capture-observer';
import { inlineLayoutRunner, ProposalPipeline } from './propose/pipeline';
import { AiAlternativesService } from './propose/alternatives.service';
import { AiProposeController } from './propose/propose.controller';
import { AiProposeService } from './propose/propose.service';
import { StyleVocabularyService } from './propose/style-vocabulary.service';
import { ListingDraftController } from './listing-draft/listing-draft.controller';
import { ListingDraftService } from './listing-draft/listing-draft.service';
import { RoomDraftController } from './room-draft/room-draft.controller';
import { RoomDraftService } from './room-draft/room-draft.service';

@Module({
  imports: [CatalogModule, RoomsModule, RateLimitModule],
  controllers: [AiProposeController, RoomDraftController, ListingDraftController],
  providers: [
    AiClient, AiUsageService, AiLeaseService, CandidateQueryService, AiUserLimitsService, AiUserThrottlerGuard,
    StyleVocabularyService, AiProposeService, AiAlternativesService, RoomDraftService, ListingDraftService,
    { provide: AI_LEASE_STORE, inject: [AppConfigService], useFactory: (config: AppConfigService) => new RedisLeaseStore(config.redisUrl) },
    {
      provide: ProposalPipeline,
      inject: [AiClient, AiUsageService, CandidateQueryService, DesignsService, ProductsService, AppConfigService],
      useFactory: (
        ai: AiClient, usage: AiUsageService, candidates: CandidateQueryService, designs: DesignsService,
        products: ProductsService, config: AppConfigService,
      ) => {
        // AI-19 F: env-gated dev/phone layout capture (off by default, refused in production by `validateEnv`).
        const captureDir = config.layoutCaptureDir;
        const logger = new Logger('AiLayoutCapture');
        const capture = captureDir
          ? createLayoutCaptureObserver(captureDir, { onError: (e) => logger.warn(`layout capture failed: ${e instanceof Error ? e.message : String(e)}`) })
          : undefined;
        return new ProposalPipeline({
        ai, usage, candidates, products, layout: inlineLayoutRunner, model: config.ai.model,
        ...(capture ? { observe: { layout: (c) => capture.layout(c) } } : {}),
        catalog: {
          catalogForProductIds: (ids) => designs.catalogForProductIds(ids),
          evaluate: (roomId, scene, stored) => designs.evaluate(roomId, scene, stored),
        },
        });
      },
    },
  ],
  exports: [AiClient, AiLeaseService, AiUsageService, CandidateQueryService, AiUserLimitsService],
})
export class AiModule {}
