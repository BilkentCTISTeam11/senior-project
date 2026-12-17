import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import { PHOTO_MODEL_QUEUE } from '@keyif/jobs/photo-model';
import { AiModule } from '../ai/ai.module';
import { StorageService } from '../storage/storage.service';
import { ConsentPolicyModule } from '../users/consent-policy.module';
import { CaptureJudgeRunner } from './capture-judge.runner';
import { CaptureJudgeService, JUDGE_REVIEW_READER } from './capture-judge.service';
import { CaptureJudgeStore } from './judge-store';
import { CaptureLeaveCheckGateInterceptor, VendorCaptureLeaveCheckController } from './capture-leave-check.controller';
import { CaptureLeaveCheckService } from './capture-leave-check.service';
import { CapturePrecheckGateInterceptor, VendorCapturePrecheckController } from './capture-precheck.controller';
import { CapturePrecheckService, PRECHECK_SLEEP } from './capture-precheck.service';
import { LeaveCheckStore } from './leave-check-store';
import { CapturePrecheckStore } from './precheck-store';
import { CaptureRefineRunner, REFINE_JOBS, RefineJobQueue } from './refine.runner';
import { CaptureRefineStore } from './refine-store';
import { ReviewGateStore } from './review-gate-store';
import { CaptureReviewGate } from './review-gate.service';

/**
 * OC-08 08b-1: the capture judge in the API. The runner (a timer, off under NODE_ENV=test) and the service (enrolment and the
 * two projections, used by the admin and vendor asset controllers). `CaptureEvidenceService` comes from its global module,
 * `StorageService` from the global storage module, the consent policy from its leaf module. OC-08c adds the pre-check: a
 * vendor route, its service and its store.
 */
@Module({
  imports: [AiModule, ConsentPolicyModule, BullModule.registerQueue({ name: PHOTO_MODEL_QUEUE })],
  controllers: [VendorCapturePrecheckController, VendorCaptureLeaveCheckController],
  providers: [
    // OC-08d: the leave check (one inline call per request over the stored evidence frames; nothing stored).
    LeaveCheckStore,
    CaptureLeaveCheckService,
    CaptureLeaveCheckGateInterceptor,
    // OC-08c: the pre-check (one inline call per request; no timer).
    CapturePrecheckStore,
    CapturePrecheckService,
    CapturePrecheckGateInterceptor,
    { provide: PRECHECK_SLEEP, useValue: (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)) },
    CaptureJudgeStore,
    CaptureJudgeService,
    CaptureJudgeRunner,
    { provide: JUDGE_REVIEW_READER, useExisting: StorageService },
    // OC-11 A: the score gate (its store, and the runner hook, queues, pull-in and decision end).
    ReviewGateStore,
    CaptureReviewGate,
    // OC-11 slice 2a: the refinement layer's runner (a timer; the worker's jobs go on the photo-model queue).
    CaptureRefineStore,
    CaptureRefineRunner,
    RefineJobQueue,
    { provide: REFINE_JOBS, useExisting: RefineJobQueue },
  ],
  // OC-09 A3: the admin pre-check history (admin module) reads through the pre-check service.
  exports: [CaptureJudgeService, CaptureJudgeRunner, CapturePrecheckService, CaptureReviewGate, CaptureRefineStore, CaptureRefineRunner],
})
export class CaptureAiModule {}
