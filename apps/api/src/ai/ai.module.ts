import { Logger, Module } from '@nestjs/common';
import { CatalogModule } from '../catalog/catalog.module';
import { HomesModule } from '../homes/homes.module';
import { ProductsService } from '../catalog/products.service';
import { AppConfigService } from '../config/app-config.service';
import { RateLimitModule } from '../rate-limit/rate-limit.module';
import { DesignsService } from '../rooms/designs.service';
import { RoomsModule } from '../rooms/rooms.module';
import { AiClient } from './ai.client';
import { AI_BUDGET_STORE, AiBudgetReservations, RedisBudgetStore } from './ai-budget-reservations';
import { AI_LEASE_STORE, AiLeaseService, RedisLeaseStore } from './ai-lease.service';
import { AiUserThrottlerGuard } from './ai-throttle.guard';
import { AiUsageService } from './ai-usage.service';
import { AiUserLimitsService } from './ai-user-limits.service';
import { CandidateQueryService } from './candidate-query.service';
import { createLayoutCaptureObserver } from './propose/layout-capture-observer';
import { ProposalPipeline } from './propose/pipeline';
import { PooledLayoutRunner } from './propose/solver-runner';
import { AiAlternativesService } from './propose/alternatives.service';
import { AiProposeController } from './propose/propose.controller';
import { AiProposeService } from './propose/propose.service';
import { LayoutAlternativesController } from './layout-alternatives/layout-alternatives.controller';
import { ALTERNATIVES_APPLY_GATE, LAYOUT_ALTERNATIVES_APPLY_GATE, LAYOUT_ALTERNATIVES_RUNNER } from './layout-alternatives/layout-alternatives.gate';
import { LayoutAlternativesFlagGuard } from './layout-alternatives/layout-alternatives.guard';
import { LayoutAlternativesService } from './layout-alternatives/layout-alternatives.service';
import { StyleVocabularyService } from './propose/style-vocabulary.service';
import { ListingDraftController } from './listing-draft/listing-draft.controller';
import { ListingDraftService } from './listing-draft/listing-draft.service';
import { RoomDraftController } from './room-draft/room-draft.controller';
import { RoomDraftService } from './room-draft/room-draft.service';

@Module({
  imports: [CatalogModule, RoomsModule, RateLimitModule, HomesModule],
  controllers: [AiProposeController, RoomDraftController, ListingDraftController, LayoutAlternativesController],
  providers: [
    AiClient, AiUsageService, AiLeaseService, AiBudgetReservations, CandidateQueryService, AiUserLimitsService, AiUserThrottlerGuard,
    StyleVocabularyService, AiProposeService, AiAlternativesService, RoomDraftService, ListingDraftService,
    // S4.5 Phase B (dev only, AI_DESIGN_ALTERNATIVES_DEV): the apply gate is one constant, see layout-alternatives.gate.ts.
    LayoutAlternativesService, LayoutAlternativesFlagGuard, { provide: LAYOUT_ALTERNATIVES_APPLY_GATE, useValue: ALTERNATIVES_APPLY_GATE },
    // A dedicated one-worker pool (never the proposal pool), so the dev routes cannot starve a normal propose. No worker is started unless the flag is on
    // and workers > 0; workers = 0 makes the routes answer 503 ALT_POOL_REQUIRED.
    { provide: LAYOUT_ALTERNATIVES_RUNNER, inject: [AppConfigService], useFactory: (config: AppConfigService) =>
      new PooledLayoutRunner({ workers: config.aiDesignAlternativesDev && config.aiSolver.workers > 0 ? 1 : 0, timeoutMs: config.aiSolver.timeoutMs, maxQueue: 2 }) },
    { provide: AI_LEASE_STORE, inject: [AppConfigService], useFactory: (config: AppConfigService) => new RedisLeaseStore(config.redisUrl) },
    { provide: AI_BUDGET_STORE, inject: [AppConfigService], useFactory: (config: AppConfigService) => new RedisBudgetStore(config.redisUrl) },
    // The layout solver runs on a small worker-thread pool (env AI_SOLVER_WORKERS, 0 = inline); destroyed with the module.
    { provide: PooledLayoutRunner, inject: [AppConfigService], useFactory: (config: AppConfigService) => new PooledLayoutRunner(config.aiSolver) },
    {
      provide: ProposalPipeline,
      inject: [AiClient, AiUsageService, CandidateQueryService, DesignsService, ProductsService, AppConfigService, PooledLayoutRunner],
      useFactory: (
        ai: AiClient, usage: AiUsageService, candidates: CandidateQueryService, designs: DesignsService,
        products: ProductsService, config: AppConfigService, layout: PooledLayoutRunner,
      ) => {
        // AI-19 F: env-gated dev/phone layout capture (off by default, refused in production by `validateEnv`).
        const captureDir = config.layoutCaptureDir;
        const logger = new Logger('AiLayoutCapture');
        const capture = captureDir
          ? createLayoutCaptureObserver(captureDir, { onError: () => logger.warn({ code: 'AI_LAYOUT_CAPTURE_FAILED' }) })
          : undefined;
        return new ProposalPipeline({
        ai, usage, candidates, products, layout, model: config.ai.model,
        ...(capture ? { observe: { layout: (c) => capture.layout(c), stage: (c) => capture.stage(c), proposal: (c) => capture.proposal(c) } } : {}),
        catalog: {
          catalogForProductIds: (ids) => designs.catalogForProductIds(ids),
          evaluate: (roomId, scene, stored) => designs.evaluate(roomId, scene, stored),
        },
        });
      },
    },
  ],
  exports: [AiClient, AiLeaseService, AiUsageService, CandidateQueryService, AiUserLimitsService, LayoutAlternativesService],
})
export class AiModule {}
