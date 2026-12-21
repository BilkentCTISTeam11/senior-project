import { getQueueToken } from '@nestjs/bullmq';
import { Global, Module } from '@nestjs/common';
import { Test, type TestingModule } from '@nestjs/testing';
import { ASSET_QUEUE } from '@keyif/jobs';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { AdminCostsController } from '../admin/admin-costs.controller';
import { PhotoModelAdminReview } from '../photo-model/photo-model-admin-review';
import { AuditService } from '../audit/audit.service';
import { CatalogModule } from '../catalog/catalog.module';
import { HomeService } from '../catalog/home.service';
import { ProductsService } from '../catalog/products.service';
import { AppConfigService } from '../config/app-config.service';
import { EntitlementsService } from '../entitlements/entitlements.service';
import { PrismaService } from '../prisma/prisma.service';
import { DesignsService } from '../rooms/designs.service';
import { RoomsModule } from '../rooms/rooms.module';
import { RoomsService } from '../rooms/rooms.service';
import { StorageService } from '../storage/storage.service';
import { ListingDraftController } from './listing-draft/listing-draft.controller';
import { ListingDraftService } from './listing-draft/listing-draft.service';
import { SettingsService } from '../settings/settings.service';
import { AiModule } from './ai.module';
import { AiClient } from './ai.client';
import { MemoryBudgetStore } from './ai-budget-memory-store';
import { AI_BUDGET_STORE, AiBudgetReservations } from './ai-budget-reservations';
import { AI_LEASE_STORE, AiLeaseService, type AiLeaseStore } from './ai-lease.service';
import { AiUserThrottlerGuard } from './ai-throttle.guard';
import { AiUsageService } from './ai-usage.service';
import { AiUserLimitsService } from './ai-user-limits.service';
import { CandidateQueryService } from './candidate-query.service';
import { ProposalPipeline } from './propose/pipeline';
import { PooledLayoutRunner } from './propose/solver-runner';
import { AiAlternativesService } from './propose/alternatives.service';
import { AiProposeController } from './propose/propose.controller';
import { AiProposeService } from './propose/propose.service';
import { StyleVocabularyService } from './propose/style-vocabulary.service';
import { RoomDraftController } from './room-draft/room-draft.controller';
import { RoomDraftService } from './room-draft/room-draft.service';

/**
 * S6: boots the REAL AiModule graph (providers, factories, the route guard, the controllers, the exports that
 * AdminCostsController needs) with Prisma, Redis and the config replaced by fakes, so a DI typo fails here and not at start-up.
 * RoomsModule and CatalogModule are replaced by stubs that export only what AiModule imports from them (DesignsService,
 * RoomsService, ProductsService): their own graphs (BullMQ queues, storage, ...) are not what is under test.
 */
const config = {
  isTest: true, isProduction: false, get: () => false, redisUrl: 'redis://127.0.0.1:1', aiSolver: { workers: 0, timeoutMs: 15_000 },
  ai: {
    model: 'claude-haiku-5-5', key: '', baseUrl: 'https://api.anthropic.com', monthlyBudgetMicroUsd: 20_000_000n, leaseTtlSeconds: 120,
    draftDailyLimit: 10,
  },
};
const prisma = { aiCall: { aggregate: vi.fn(), create: vi.fn(), findMany: vi.fn(), groupBy: vi.fn() }, $queryRaw: vi.fn() };
const entitlements = { assertUser: vi.fn(), forUser: vi.fn(), aiProposalReceipt: vi.fn(), consumeAiProposal: vi.fn() };
const store: AiLeaseStore = { acquire: vi.fn(async () => true), renew: vi.fn(async () => true), release: vi.fn(async () => undefined), close: vi.fn(async () => undefined) };

@Global()
@Module({
  providers: [
    { provide: AppConfigService, useValue: config },
    { provide: PrismaService, useValue: prisma },
    { provide: StorageService, useValue: { client: { send: vi.fn() }, bucket: 'test' } },
    { provide: EntitlementsService, useValue: entitlements },
  ],
  exports: [AppConfigService, PrismaService, EntitlementsService, StorageService],
})
class GlobalFakes {}

@Module({
  providers: [{ provide: DesignsService, useValue: {} }, { provide: RoomsService, useValue: {} }],
  exports: [DesignsService, RoomsService],
})
class RoomsStub {}

@Module({
  providers: [{ provide: ProductsService, useValue: {} }, { provide: HomeService, useValue: {} }],
  exports: [ProductsService, HomeService],
})
class CatalogStub {}

describe('AiModule dependency graph (S6)', () => {
  let moduleRef: TestingModule;
  beforeAll(async () => {
    moduleRef = await Test.createTestingModule({
      imports: [GlobalFakes, AiModule],
      // AdminModule declares AdminCostsController and imports AiModule; its other dependencies are stubbed here.
      controllers: [AdminCostsController],
      providers: [
        { provide: SettingsService, useValue: {} },
        { provide: AuditService, useValue: {} },
        { provide: getQueueToken(ASSET_QUEUE), useValue: {} },
        // OC-10a review M1: the costs page's retry asks the photo-model hooks (AdminModule imports PhotoModelModule for them).
        { provide: PhotoModelAdminReview, useValue: {} },
      ],
    })
      .overrideModule(RoomsModule).useModule(RoomsStub)
      .overrideModule(CatalogModule).useModule(CatalogStub)
      .overrideProvider(AI_LEASE_STORE).useValue(store)
      .overrideProvider(AI_BUDGET_STORE).useValue(new MemoryBudgetStore())
      .compile();
  });
  let closed = false;
  afterAll(async () => { if (!closed) await moduleRef.close(); });

  it('resolves the propose service, its pipeline and every provider it needs', () => {
    for (const token of [
      AiProposeService, ProposalPipeline, AiClient, AiUsageService, AiLeaseService, AiBudgetReservations, CandidateQueryService, AiUserLimitsService,
      StyleVocabularyService, RoomDraftService, AiAlternativesService, ListingDraftService,
    ]) {
      expect(moduleRef.get(token, { strict: false }), String(token)).toBeDefined();
    }
    expect(moduleRef.get(ProposalPipeline, { strict: false })).toBeInstanceOf(ProposalPipeline);
  });

  it('resolves the route guard, with the throttler options and storage of RateLimitModule', () => {
    expect(moduleRef.get(AiUserThrottlerGuard, { strict: false })).toBeInstanceOf(AiUserThrottlerGuard);
  });

  it('resolves the proposal, room and vendor listing controllers', () => {
    expect(moduleRef.get(AiProposeController, { strict: false })).toBeInstanceOf(AiProposeController);
    expect(moduleRef.get(RoomDraftController, { strict: false })).toBeInstanceOf(RoomDraftController);
    expect(moduleRef.get(ListingDraftController, { strict: false })).toBeInstanceOf(ListingDraftController);
  });

  it('exports AiUsageService (and the rest) to a controller outside the module: AdminCostsController resolves', () => {
    const controller = moduleRef.get(AdminCostsController);
    expect(controller).toBeInstanceOf(AdminCostsController);
    expect(controller['aiUsage']).toBe(moduleRef.get(AiUsageService, { strict: false }));
  });

  it('wires the lease service to the (fake) store and shuts it down with the module, no Redis involved', async () => {
    const lease = await moduleRef.get(AiLeaseService, { strict: false }).acquire('user:u1');
    expect(store.acquire).toHaveBeenCalledOnce();
    await lease.release();
    expect(store.release).toHaveBeenCalledOnce();
  });

  it('provides the solver runner from env AI_SOLVER_WORKERS (0 here = inline) and destroys it with the module (the Nest lifecycle reaches the factory instance)', async () => {
    expect(moduleRef.get(PooledLayoutRunner, { strict: false }).workers).toBe(0);
    const destroyed = vi.spyOn(PooledLayoutRunner.prototype, 'onModuleDestroy');
    await moduleRef.close();
    closed = true;
    // the proposal pool and the dedicated (flag-gated, one-worker) layout-alternatives pool
    expect(destroyed).toHaveBeenCalledTimes(2);
    destroyed.mockRestore();
  });
});
