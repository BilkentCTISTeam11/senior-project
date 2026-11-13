import { Module } from '@nestjs/common';
import { AiModule } from '../ai/ai.module';
import { StorageService } from '../storage/storage.service';
import { ConsentPolicyModule } from '../users/consent-policy.module';
import { CaptureJudgeRunner } from './capture-judge.runner';
import { CaptureJudgeService, JUDGE_REVIEW_READER } from './capture-judge.service';
import { CaptureJudgeStore } from './judge-store';

/**
 * OC-08 08b-1: the capture judge in the API. The runner (a timer, off under NODE_ENV=test) and the service (enrolment and the
 * two projections, used by the admin and vendor asset controllers). `CaptureEvidenceService` comes from its global module,
 * `StorageService` from the global storage module, the consent policy from its leaf module.
 */
@Module({
  imports: [AiModule, ConsentPolicyModule],
  providers: [
    CaptureJudgeStore,
    CaptureJudgeService,
    CaptureJudgeRunner,
    { provide: JUDGE_REVIEW_READER, useExisting: StorageService },
  ],
  exports: [CaptureJudgeService, CaptureJudgeRunner],
})
export class CaptureAiModule {}
