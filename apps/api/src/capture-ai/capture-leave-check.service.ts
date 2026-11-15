import { randomUUID } from 'node:crypto';
import { ConflictException, ForbiddenException, Inject, Injectable, Logger, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { AiHttpException } from '../ai/ai-http';
import { AiClient } from '../ai/ai.client';
import { AiError } from '../ai/ai.errors';
import { AI_TOKEN_CAPS } from '../ai/ai.types';
import { CaptureEvidenceService } from '../capture-evidence/capture-evidence.service';
import { AppConfigService } from '../config/app-config.service';
import { CONSENT_POLICY, type ConsentPolicy } from '../users/consent';
import { PRECHECK_SLEEP, type PrecheckSleep } from './capture-precheck.service';
import { judgeEvidence } from './judge-rules';
import { LEAVE_CHECK_SYSTEM, leaveCheckTask } from './leave-check-prompt';
import {
  LEAVE_CHECK_ASSET_LIMIT, leaveCheckAdvice, leaveCheckAnswerOf, leaveCheckCallTimeoutMs, leaveCheckFrames, leaveCheckGate, leaveCheckMessage,
  leaveCheckOperationPrefix, type LeaveCheckGate, type LeaveCheckRead, type VendorLeaveCheck,
} from './leave-check-rules';
import { LEAVE_CHECK_SCHEMA } from './leave-check-schema';
import { LeaveCheckStore } from './leave-check-store';
import { PRECHECK_BUSY_TRIES, PRECHECK_BUSY_WAIT_MS, PRECHECK_VENDOR_DAILY, secondsToNextUtcDay, utcDayStart } from './precheck-rules';
import { CapturePrecheckStore } from './precheck-store';

/** A `VendorProfile.id` as `AiClient` accepts it (uuid v7, canonical). */
const VENDOR_PROFILE_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

export const LEAVE_CHECK_UNAVAILABLE = { code: 'CAPTURE_LEAVE_CHECK_UNAVAILABLE', message: 'The check is not available now.' } as const;
const NO_FRAMES = { code: 'LEAVE_CHECK_NO_FRAMES', message: 'This scan has no photos that can be checked.' } as const;
const notFound = () => new NotFoundException({ code: 'NOT_FOUND', message: 'Not found.' });

export interface LeaveCheckRequest {
  vendorId: string;
  userId: string;
  /** The vendor's own live OBJECT product (the controller checked it). */
  productId: string;
  /** The root scan whose evidence frames are checked. */
  assetId: string;
  /** Aborted when the client went away: the call is cut off (and booked by the client) instead of running for nobody. */
  signal?: AbortSignal;
}

/**
 * OC-08d: the leave check (OC-08 §3a; OC-06c-3). After a shoot, while the vendor is still next to the product, the scan's
 * stored evidence frames go to `capture-precheck` (Haiku) once; the answer says which sides are missing, whether most frames
 * are blurred, which parts need a close-up, and the three conditions that hold for frames. Code turns that into advice codes.
 *
 * It decides nothing and stores nothing: no table, no cache, no log of the answer; the client's ledger row is all that remains.
 * On any failure the phone shows "the check is not available now".
 */
@Injectable()
export class CaptureLeaveCheckService {
  private readonly log = new Logger(CaptureLeaveCheckService.name);

  constructor(
    private readonly store: LeaveCheckStore,
    private readonly prechecks: CapturePrecheckStore,
    private readonly ai: AiClient,
    private readonly evidence: CaptureEvidenceService,
    private readonly config: AppConfigService,
    @Inject(CONSENT_POLICY) private readonly policy: ConsentPolicy,
    @Inject(PRECHECK_SLEEP) private readonly sleep: PrecheckSleep,
  ) {}

  /** ON only when switched on (`CAPTURE_LEAVE_CHECK_ENABLED`), both capture ceilings above 0, evidence storage on and the deadline long enough. */
  gate(): LeaveCheckGate {
    return leaveCheckGate({
      enabled: this.config.captureLeaveCheckEnabled,
      captureBudgetMicroUsd: this.config.aiCapture.monthlyBudgetMicroUsd,
      vendorBudgetMicroUsd: this.config.aiCapture.vendorMonthlyBudgetMicroUsd,
      evidenceStorage: this.evidence.enabled,
      leaseTtlSeconds: this.config.ai.leaseTtlSeconds,
    });
  }

  /** 503 while the leave check cannot work; the body is not read then (`CaptureLeaveCheckGateInterceptor`). */
  assertAvailable(): void {
    if (this.gate() !== 'ON') throw new ServiceUnavailableException(LEAVE_CHECK_UNAVAILABLE);
  }

  /**
   * Order: everything that costs nothing first, then the read of the frames, then the one call.
   *  1. 503 while off;
   *  2. 404 unless the asset is a root vendor scan of this product;
   *  3. 400 OBJECT_CAPTURE_CONSENT_REQUIRED / OUTDATED: the caller's own current grant;
   *  4. 409 LEAVE_CHECK_NO_FRAMES without a live scan-frame set at the required consent version (the judge's rule);
   *  5. 403 LEAVE_CHECK_NOT_UPLOADER unless the caller uploaded that set (the consent that covers the frames is the uploader's);
   *  6. 429 CAPTURE_LEAVE_CHECK_ASSET_LIMIT at 3 billed leave checks of the asset, 429 CAPTURE_LEAVE_CHECK_DAILY_LIMIT at 30
   *     billed `capture-precheck` calls of the vendor today (pre-checks and leave checks together);
   *  7. the frames (`readFrames`, whose own live check is the last before the call), the call, retried while the vendor's lease
   *     is taken (`AI_BUSY`), then 429 from the AI error filter.
   */
  async run(request: LeaveCheckRequest, now: Date = new Date()): Promise<VendorLeaveCheck> {
    this.assertAvailable();
    // A vendor id the client would refuse as a request error (never a real profile's): not available, rather than a 500.
    if (!VENDOR_PROFILE_ID.test(request.vendorId)) throw new ServiceUnavailableException(LEAVE_CHECK_UNAVAILABLE);

    const asset = await this.store.asset(request.productId, request.assetId);
    if (!asset || asset.tier !== 'TIER3_VENDOR_SCAN' || asset.repairSourceAssetId !== null) throw notFound();
    await this.evidence.assertObjectCaptureConsent(request.userId);

    const set = judgeEvidence(await this.evidence.forAsset(asset.id), this.policy.required.OBJECT_CAPTURE);
    const owner = set ? await this.store.scanSetUploader(set.id) : null;
    if (!set || !owner) throw new ConflictException(NO_FRAMES);
    if (owner.uploadedById !== request.userId) {
      throw new ForbiddenException({ code: 'LEAVE_CHECK_NOT_UPLOADER', message: 'Only the person who took these photos can have them checked.' });
    }

    if ((await this.store.assetCalls(request.vendorId, asset.id)) >= LEAVE_CHECK_ASSET_LIMIT) {
      throw new AiHttpException(429, 'CAPTURE_LEAVE_CHECK_ASSET_LIMIT', 'This scan has used its checks.', { limit: LEAVE_CHECK_ASSET_LIMIT });
    }
    if ((await this.prechecks.callsSince(request.vendorId, utcDayStart(now))) >= PRECHECK_VENDOR_DAILY) {
      throw new AiHttpException(429, 'CAPTURE_LEAVE_CHECK_DAILY_LIMIT', 'This store has used today\'s checks.', { limit: PRECHECK_VENDOR_DAILY }, secondsToNextUtcDay(now));
    }

    let all: Buffer[];
    try {
      all = await this.evidence.readFrames(set.id);
    } catch (error) {
      // The set died since it was looked up (an approval, a withdrawal, a newer upload): nothing to check.
      if (error instanceof NotFoundException) throw new ConflictException(NO_FRAMES);
      throw error;
    }
    const frames = leaveCheckFrames(set.frames).map((index) => all[index]).filter((frame): frame is Buffer => frame !== undefined);
    if (frames.length === 0) throw new ConflictException(NO_FRAMES);

    const operationId = `${leaveCheckOperationPrefix(asset.id)}${randomUUID()}`;
    let read: LeaveCheckRead;
    try {
      const result = await this.call(request.signal, () => this.ai.generate<LeaveCheckRead>({
        feature: 'capture-precheck',
        vendorId: request.vendorId,
        operationId,
        systemPrefix: LEAVE_CHECK_SYSTEM,
        schema: LEAVE_CHECK_SCHEMA as Record<string, unknown>,
        messages: [leaveCheckMessage(frames, leaveCheckTask(frames.length))],
        effort: 'low',
        maxTokens: AI_TOKEN_CAPS['capture-precheck'],
        timeoutMs: leaveCheckCallTimeoutMs(this.config.ai.leaseTtlSeconds),
        // No `productSeen` is an invalid answer: the client books it as `invalid_output` and throws AI_INVALID_OUTPUT.
        parse: (json) => leaveCheckAnswerOf(json) ?? (undefined as unknown as LeaveCheckRead),
        ...(request.signal ? { signal: request.signal } : {}),
      }));
      read = result.data;
    } catch (error) {
      // Only the operation and the error's name: never the answer, a frame or a key.
      this.log.warn(`Capture leave check ${operationId} failed: ${error instanceof AiError ? error.code : (error as Error)?.name ?? 'error'}`);
      throw error;
    }

    return { evidenceId: set.id, checkedAt: now.toISOString(), frames: frames.length, readable: read.productSeen, advice: leaveCheckAdvice(read) };
  }

  /** As the pre-check's: `AI_BUSY` is tried again a few times (nothing was sent or booked); every other error is passed on at once. */
  private async call<T>(signal: AbortSignal | undefined, attempt: () => Promise<T>): Promise<T> {
    for (let tried = 1; ; tried++) {
      if (signal?.aborted) throw new AiError('AI_ABORTED');
      try {
        return await attempt();
      } catch (error) {
        if (!(error instanceof AiError) || error.code !== 'AI_BUSY' || tried >= PRECHECK_BUSY_TRIES) throw error;
        await this.sleep(PRECHECK_BUSY_WAIT_MS);
      }
    }
  }
}
