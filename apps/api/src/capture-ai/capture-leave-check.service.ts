import { randomUUID } from 'node:crypto';
import {
  BadRequestException, ConflictException, ForbiddenException, HttpException, Inject, Injectable, Logger, NotFoundException, ServiceUnavailableException,
} from '@nestjs/common';
import { AiHttpException } from '../ai/ai-http';
import { AiLeaseService, type AiLease } from '../ai/ai-lease.service';
import { AiClient } from '../ai/ai.client';
import { AiError } from '../ai/ai.errors';
import { AI_TOKEN_CAPS } from '../ai/ai.types';
import { CaptureEvidenceService, EVIDENCE_UNAVAILABLE } from '../capture-evidence/capture-evidence.service';
import { AppConfigService } from '../config/app-config.service';
import { CONSENT_POLICY, CONSENT_TEXTS, type ConsentPolicy, type ConsentTexts } from '../users/consent';
import { PRECHECK_SLEEP, type PrecheckSleep } from './capture-precheck.service';
import { judgeEvidence } from './judge-rules';
import { LEAVE_CHECK_SYSTEM, leaveCheckTask } from './leave-check-prompt';
import {
  LEAVE_CHECK_ASSET_LIMIT, LEAVE_CHECK_ASSET_WINDOW_MS, LEAVE_CHECK_CONSENT_VERSION, leaveCheckAdvice, leaveCheckAnswerOf, leaveCheckCallTimeoutMs,
  leaveCheckConsentCovers, leaveCheckFrames, leaveCheckGate, leaveCheckGrantableTexts, leaveCheckMessage, leaveCheckOperationPrefix,
  type LeaveCheckConsentText, type LeaveCheckGate, type LeaveCheckRead, type VendorLeaveCheck,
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
 * On any failure the phone shows nothing and goes on.
 */
@Injectable()
export class CaptureLeaveCheckService {
  private readonly log = new Logger(CaptureLeaveCheckService.name);

  constructor(
    private readonly store: LeaveCheckStore,
    private readonly prechecks: CapturePrecheckStore,
    private readonly ai: AiClient,
    private readonly leases: AiLeaseService,
    private readonly evidence: CaptureEvidenceService,
    private readonly config: AppConfigService,
    @Inject(CONSENT_POLICY) private readonly policy: ConsentPolicy,
    @Inject(PRECHECK_SLEEP) private readonly sleep: PrecheckSleep,
    @Inject(CONSENT_TEXTS) private readonly texts: ConsentTexts,
  ) {}

  /**
   * ON only when switched on (`CAPTURE_LEAVE_CHECK_ENABLED`), both capture ceilings above 0, evidence storage on, the deadline
   * long enough, and some OBJECT_CAPTURE text of a version from `LEAVE_CHECK_CONSENT_VERSION` to the policy's `latest`
   * grantable here (in production: released, OC-00 rules 13 and 25).
   */
  gate(): LeaveCheckGate {
    return leaveCheckGate({
      enabled: this.config.captureLeaveCheckEnabled,
      captureBudgetMicroUsd: this.config.aiCapture.monthlyBudgetMicroUsd,
      vendorBudgetMicroUsd: this.config.aiCapture.vendorMonthlyBudgetMicroUsd,
      evidenceStorage: this.evidence.enabled,
      leaseTtlSeconds: this.config.ai.leaseTtlSeconds,
      consentTextGrantable: this.grantableTexts().length > 0,
    });
  }

  /** The texts that cover the leave check and can be granted here now (version, locale, sha256). */
  private grantableTexts(): LeaveCheckConsentText[] {
    return leaveCheckGrantableTexts(this.texts, this.policy.latest.OBJECT_CAPTURE, this.config.isProduction);
  }

  /** 503 while the leave check cannot work; the body is not read then (`CaptureLeaveCheckGateInterceptor`). */
  assertAvailable(): void {
    if (this.gate() !== 'ON') throw new ServiceUnavailableException(LEAVE_CHECK_UNAVAILABLE);
  }

  /**
   * Order: everything that costs nothing first; then the vendor's lease; under it the caps, the read of the frames and the call.
   *  1. 503 while off;
   *  2. 404 unless the asset is a root vendor scan of this product;
   *  3. 400 OBJECT_CAPTURE_CONSENT_REQUIRED / OUTDATED: the caller's own current grant for scan frames, and OUTDATED too unless
   *     one of the caller's active rows is a grant of a text that covers the leave check and can be granted now: version from
   *     `LEAVE_CHECK_CONSENT_VERSION` up, and version, locale and sha256 all equal to that text's (OC-00 rule 25 (a), second
   *     review: a grant of a draft whose wording changed at release, or of a locale not released, does not count);
   *  4. 409 LEAVE_CHECK_NO_FRAMES without a live scan-frame set at the required consent version (the judge's rule);
   *  5. 403 LEAVE_CHECK_NOT_UPLOADER unless the caller uploaded that set (the consent that covers the frames is the uploader's);
   *  6. the frame plan, from the recorded sizes (nothing read yet);
   *  7. the caller-owned `vendor:<id>` lease, the one the client itself would take, retried a few times while another capture
   *     call of the vendor holds it (then 429 AI_BUSY). Taken before the counts and the read (review M1, m3): every waiting
   *     happens before the frames exist in memory, and two overlapping requests of a vendor count one after the other;
   *  8. under the lease: 429 CAPTURE_LEAVE_CHECK_ASSET_LIMIT at 3 billed leave checks of the asset, 429
   *     CAPTURE_LEAVE_CHECK_DAILY_LIMIT at 30 billed `capture-precheck` calls of the vendor today (both kinds together);
   *  9. the chosen frames (`readFrames`: its live check of the set is the last check before the call), then at once the call,
   *     with the lease passed in and no retry. What remains unchecked is inside `generate`: its budget reads, its token count
   *     (which already sends the frames) and its stream; a withdrawal in that window is not seen.
   */
  async run(request: LeaveCheckRequest, now: Date = new Date()): Promise<VendorLeaveCheck> {
    this.assertAvailable();
    // A vendor id the client would refuse as a request error (never a real profile's): not available, rather than a 500.
    if (!VENDOR_PROFILE_ID.test(request.vendorId)) throw new ServiceUnavailableException(LEAVE_CHECK_UNAVAILABLE);

    const asset = await this.store.asset(request.productId, request.assetId);
    if (!asset || asset.tier !== 'TIER3_VENDOR_SCAN' || asset.repairSourceAssetId !== null) throw notFound();
    await this.evidence.assertObjectCaptureConsent(request.userId, 'SCAN_FRAMES');
    // OC-00 rule 25 (a): the texts that cover the leave check are version 2 and later; a grant of version 1 covers keeping the
    // photos only. The row must name the very text that can be granted now (version, locale, sha256), not only its version.
    if (!leaveCheckConsentCovers(await this.store.objectCaptureConsents(request.userId), this.grantableTexts())) {
      throw new BadRequestException({
        code: 'OBJECT_CAPTURE_CONSENT_OUTDATED', message: 'The consent given is for an older text; it has to be given again.',
        details: { requiredVersion: LEAVE_CHECK_CONSENT_VERSION, latestVersion: this.policy.latest.OBJECT_CAPTURE },
      });
    }

    // Review M1: the phone sends the scan's first asset id; after a size re-check the photos are on the scan's newest version
    // (`forScan`). The per-asset cap below stays on the id the phone sends, so a re-check does not give the scan new checks.
    const set = judgeEvidence(await this.evidence.forScan(asset.id), this.policy.required.OBJECT_CAPTURE);
    const owner = set ? await this.store.scanSetUploader(set.id) : null;
    if (!set || !owner) throw new ConflictException(NO_FRAMES);
    if (owner.uploadedById !== request.userId) {
      throw new ForbiddenException({ code: 'LEAVE_CHECK_NOT_UPLOADER', message: 'Only the person who took these photos can have them checked.' });
    }
    // Planned from the recorded sizes, so only the frames that are sent are ever read (review m7).
    const plan = leaveCheckFrames(set.frames);
    if (plan.length === 0) throw new ConflictException(NO_FRAMES);

    const lease = await this.acquire(request.vendorId, request.signal);
    try {
      if ((await this.store.assetCalls(request.vendorId, asset.id, new Date(now.getTime() - LEAVE_CHECK_ASSET_WINDOW_MS))) >= LEAVE_CHECK_ASSET_LIMIT) {
        throw new AiHttpException(429, 'CAPTURE_LEAVE_CHECK_ASSET_LIMIT', 'This scan has used its checks.', { limit: LEAVE_CHECK_ASSET_LIMIT });
      }
      if ((await this.prechecks.callsSince(request.vendorId, utcDayStart(now))) >= PRECHECK_VENDOR_DAILY) {
        throw new AiHttpException(429, 'CAPTURE_LEAVE_CHECK_DAILY_LIMIT', 'This store has used today\'s checks.', { limit: PRECHECK_VENDOR_DAILY }, secondsToNextUtcDay(now));
      }
      if (request.signal?.aborted) throw new AiError('AI_ABORTED');

      const frames = await this.readFrames(set.id, plan);
      if (request.signal?.aborted) throw new AiError('AI_ABORTED');

      const operationId = `${leaveCheckOperationPrefix(asset.id)}${randomUUID()}`;
      let read: LeaveCheckRead;
      try {
        const result = await this.ai.generate<LeaveCheckRead>({
          feature: 'capture-precheck',
          vendorId: request.vendorId,
          operationId,
          systemPrefix: LEAVE_CHECK_SYSTEM,
          schema: LEAVE_CHECK_SCHEMA as Record<string, unknown>,
          messages: [leaveCheckMessage(frames, leaveCheckTask(frames.length))],
          effort: 'low',
          maxTokens: AI_TOKEN_CAPS['capture-precheck'],
          timeoutMs: leaveCheckCallTimeoutMs(this.config.ai.leaseTtlSeconds),
          lease,
          // No `productSeen` is an invalid answer: the client books it as `invalid_output` and throws AI_INVALID_OUTPUT.
          parse: (json) => leaveCheckAnswerOf(json) ?? (undefined as unknown as LeaveCheckRead),
          ...(request.signal ? { signal: request.signal } : {}),
        });
        read = result.data;
      } catch (error) {
        // Only the operation and the error's name: never the answer, a frame or a key.
        this.log.warn(`Capture leave check ${operationId} failed: ${error instanceof AiError ? error.code : (error as Error)?.name ?? 'error'}`);
        throw error;
      }
      return { evidenceId: set.id, checkedAt: now.toISOString(), frames: frames.length, readable: read.productSeen, advice: leaveCheckAdvice(read) };
    } finally {
      await lease.release();
    }
  }

  /**
   * The chosen frames, all of them or nothing (review m4, m7): a set that died meanwhile is 409; storage off or failing is 503
   * (from the evidence service); anything else (a frame that does not match its hash, a short read) is 503 too, logged by the
   * error's name only (an error object can name a bucket or a key).
   */
  private async readFrames(id: string, plan: readonly number[]): Promise<Buffer[]> {
    let frames: Buffer[];
    try {
      frames = await this.evidence.readFrames(id, plan);
    } catch (error) {
      if (error instanceof NotFoundException) throw new ConflictException(NO_FRAMES);
      if (error instanceof HttpException) throw error;
      this.log.warn(`Capture leave check: the frames of a set could not be read: ${(error as Error)?.name ?? 'error'}`);
      throw new ServiceUnavailableException(EVIDENCE_UNAVAILABLE);
    }
    if (frames.length !== plan.length) {
      this.log.warn('Capture leave check: a set answered with fewer frames than asked for');
      throw new ServiceUnavailableException(EVIDENCE_UNAVAILABLE);
    }
    return frames;
  }

  /**
   * The vendor's lease (`vendor:<id>`, the subject `AiClient` checks a passed lease against). `AI_BUSY` means another capture
   * call of the vendor holds it; nothing is read or sent meanwhile. Tried a few times, then passed on (429 from the filter).
   */
  private async acquire(vendorId: string, signal: AbortSignal | undefined): Promise<AiLease> {
    for (let tried = 1; ; tried++) {
      if (signal?.aborted) throw new AiError('AI_ABORTED');
      try {
        return await this.leases.acquire(`vendor:${vendorId}`);
      } catch (error) {
        if (!(error instanceof AiError) || error.code !== 'AI_BUSY' || tried >= PRECHECK_BUSY_TRIES) throw error;
        await this.sleep(PRECHECK_BUSY_WAIT_MS);
      }
    }
  }
}
