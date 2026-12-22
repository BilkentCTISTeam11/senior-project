import { getQueueToken } from '@nestjs/bullmq';
import { Global, Module } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { ASSET_QUEUE } from '@keyif/jobs';
import { PHOTO_MODEL_QUEUE, PHOTO_MODEL_SCULPT_QUEUE } from '@keyif/jobs/photo-model';
import { describe, expect, it, vi } from 'vitest';
import { AiClient } from '../ai/ai.client';
import { AiModule } from '../ai/ai.module';
import { AuditService } from '../audit/audit.service';
import { StepUpService } from '../auth/step-up/step-up.service';
import { CaptureEvidenceModule } from '../capture-evidence/capture-evidence.module';
import { PHOTO_SET_RUN_SEAM } from '../capture-evidence/photo-set-run.seam';
import { ProductPhotoSetService } from '../capture-evidence/product-photo-set.service';
import { AppConfigService } from '../config/app-config.service';
import { MailService } from '../mail/mail.service';
import { PrismaService } from '../prisma/prisma.service';
import { PerUserRateCounter } from '../rate-limit/per-user-throttle';
import { StorageService } from '../storage/storage.service';
import { TenantService } from '../tenancy/tenant.service';
import { PhotoModelJobModule } from './photo-model-job.module';
import { VendorPhotoModelController } from './photo-model.controller';
import { PHOTO_MODEL_BUILDER, ThreadedPhotoModelBuilder } from './photo-model-builder';
import { PHOTO_MODEL_SCULPT_JOBS } from './agent-loop';
import { PHOTO_MODEL_JOBS, PhotoModelJobQueue, PhotoModelRunner, PhotoModelSculptJobQueue } from './photo-model.runner';
import { PhotoModelPause, PhotoModelService } from './photo-model.service';
import { PhotoModelPurgeSweep } from './photo-model.sweep';
import { PhotoSetRunGuard } from './photo-set-run.guard';
import { PhotoModelRunStore } from './run-store';

/**
 * OC-10a part 7: the module's wiring, resolved by Nest itself. A provider that cannot be resolved would stop the API at
 * boot in every environment, switch on or off, so this is checked without a database: the application's global modules are
 * stood in for by values, the heavy AI module by one that exports a client, the queue by an object.
 */
const config = {
  isTest: true, isProduction: false, evidenceStorage: null,
  photoModel: { enabled: false, maxRounds: 6, productBudgetMicroUsd: 6_000_000n, allowedVendorIds: [] },
  aiCapture: { monthlyBudgetMicroUsd: 0n, vendorMonthlyBudgetMicroUsd: 0n, buildMonthlyBudgetMicroUsd: 0n },
  ai: { key: '' },
};
@Global()
@Module({
  providers: [
    { provide: PrismaService, useValue: {} }, { provide: AppConfigService, useValue: config }, { provide: StorageService, useValue: { reviewStorageConfigured: false } },
    { provide: TenantService, useValue: {} }, { provide: AuditService, useValue: {} },
    // The per-account counter of `@ThrottlePerUser` (the application's RateLimitModule is global).
    { provide: PerUserRateCounter, useValue: new PerUserRateCounter() },
    // `@StepUp` on the caps reset (the application's step-up module is global).
    { provide: StepUpService, useValue: {} },
    // OC-37: the vendor's mail when a round ends (the application's mail module is global).
    { provide: MailService, useValue: {} },
  ],
  exports: [PrismaService, AppConfigService, StorageService, TenantService, AuditService, PerUserRateCounter, StepUpService, MailService],
})
class AppGlobals {}
@Module({ providers: [{ provide: AiClient, useValue: {} }], exports: [AiClient] })
class AiStandIn {}

describe('PhotoModelJobModule', () => {
  it('resolves with the evidence module: runner, sweep, service, routes; the photo-set service asks the real seam; nothing starts under test', async () => {
    const add = vi.fn();
    const assetAdd = vi.fn();
    const sculptAdd = vi.fn();
    const moduleRef = await Test.createTestingModule({ imports: [AppGlobals, PhotoModelJobModule, CaptureEvidenceModule] })
      .overrideModule(AiModule).useModule(AiStandIn)
      .overrideProvider(getQueueToken(ASSET_QUEUE)).useValue({ add: assetAdd })
      .overrideProvider(getQueueToken(PHOTO_MODEL_QUEUE)).useValue({ add })
      .overrideProvider(getQueueToken(PHOTO_MODEL_SCULPT_QUEUE)).useValue({ add: sculptAdd })
      .compile();
    await moduleRef.init();
    try {
      for (const provider of [PhotoModelRunner, PhotoModelPurgeSweep, PhotoModelService, PhotoModelPause, VendorPhotoModelController]) {
        expect(moduleRef.get(provider, { strict: false })).toBeInstanceOf(provider);
      }
      expect(moduleRef.get(PHOTO_MODEL_BUILDER, { strict: false })).toBeInstanceOf(ThreadedPhotoModelBuilder);
      expect(moduleRef.get(PHOTO_MODEL_JOBS, { strict: false })).toBeInstanceOf(PhotoModelJobQueue);
      // One seam for the application: the guard of the photo-model module, with the one run store.
      const seam = moduleRef.get(PHOTO_SET_RUN_SEAM, { strict: false });
      expect(seam).toBeInstanceOf(PhotoSetRunGuard);
      expect((moduleRef.get(ProductPhotoSetService, { strict: false }) as unknown as { runs: unknown }).runs).toBe(seam);
      expect((seam as unknown as { runs: unknown }).runs).toBe(moduleRef.get(PhotoModelRunStore, { strict: false }));
      // The service the runner and the routes share is one instance, and so is the pause.
      expect((moduleRef.get(PhotoModelRunner, { strict: false }) as unknown as { pause: unknown }).pause).toBe(moduleRef.get(PhotoModelPause, { strict: false }));
      // The jobs go to the photo-model queue (never the asset queue) with the photo-model job's own id, unchanged by the move.
      await moduleRef.get<PhotoModelJobQueue>(PHOTO_MODEL_JOBS, { strict: false }).enqueue({ type: 'photo-model-render', versionId: '11111111-2222-4333-8444-555555555555', tries: 1 });
      await moduleRef.get<PhotoModelJobQueue>(PHOTO_MODEL_JOBS, { strict: false }).enqueue({ type: 'photo-model-scan', runId: '11111111-2222-4333-8444-555555555555', wait: 'abc', tries: 2 });
      expect(add).toHaveBeenCalledWith('photo-model-render', { type: 'photo-model-render', versionId: '11111111-2222-4333-8444-555555555555', tries: 1 },
        expect.objectContaining({ jobId: 'pm-render-11111111-2222-4333-8444-555555555555-1', attempts: 2 }));
      expect(add).toHaveBeenCalledWith('photo-model-scan', expect.objectContaining({ type: 'photo-model-scan' }),
        expect.objectContaining({ jobId: 'pm-scan-11111111-2222-4333-8444-555555555555-abc-2' }));
      expect(assetAdd).not.toHaveBeenCalled();
      // OC-17 part A2: the DETAILED engine's build job goes to the sculpt queue, never the photo-model one, under `pm-sculpt-<runId>-<wait>-<try>`.
      const sculpt = moduleRef.get<PhotoModelSculptJobQueue>(PHOTO_MODEL_SCULPT_JOBS, { strict: false });
      expect(sculpt).toBeInstanceOf(PhotoModelSculptJobQueue);
      const waitMs = 1_800_000_000_000;
      const job = { type: 'photo-model-sculpt' as const, runId: '11111111-2222-4333-8444-555555555555', roundId: '22222222-2222-4333-8444-555555555555', build: 3, wait: waitMs.toString(36), waitMs, tries: 2, language: 'python' as const };
      await sculpt.enqueue(job);
      expect(sculptAdd).toHaveBeenCalledWith('photo-model-sculpt', job, expect.objectContaining({ jobId: `pm-sculpt-11111111-2222-4333-8444-555555555555-${waitMs.toString(36)}-2`, attempts: 2 }));
      expect(add).toHaveBeenCalledTimes(2);
      await expect(sculpt.enqueue({ ...job, wait: 'zzz' })).rejects.toThrow();
      // The accept's process-asset still has the asset queue.
      expect(moduleRef.get(getQueueToken(ASSET_QUEUE), { strict: false })).toEqual({ add: assetAdd });
      // Switched off and under test: the gate is OFF and a run claims nothing.
      expect(await moduleRef.get(PhotoModelRunner, { strict: false }).runOnce()).toEqual({ gate: 'OFF', interrupted: 0, claimed: 0, outcomes: [] });
    } finally {
      await moduleRef.close();
    }
  });
});
