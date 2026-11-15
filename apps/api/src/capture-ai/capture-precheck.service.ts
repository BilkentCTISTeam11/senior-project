import { randomUUID } from 'node:crypto';
import { BadRequestException, Inject, Injectable, Logger, ServiceUnavailableException } from '@nestjs/common';
import { AiHttpException } from '../ai/ai-http';
import { AiClient } from '../ai/ai.client';
import { AiError } from '../ai/ai.errors';
import { AI_TOKEN_CAPS } from '../ai/ai.types';
import { CaptureEvidenceService } from '../capture-evidence/capture-evidence.service';
import { processFrame } from '../capture-evidence/evidence-frames';
import { frameHttpError } from '../capture-evidence/frame-errors';
import { AppConfigService } from '../config/app-config.service';
import { precheckAnswerOf, type StoredPrecheck } from './precheck-answer';
import { PRECHECK_PROMPT_VERSION, PRECHECK_SYSTEM, precheckTask, type PrecheckSource } from './precheck-prompt';
import {
  PRECHECK_BUSY_TRIES, PRECHECK_BUSY_WAIT_MS, PRECHECK_MAX_PHOTOS, PRECHECK_VENDOR_DAILY, precheckCallTimeoutMs, precheckGate, precheckMessage,
  adminPrecheck, secondsToNextUtcDay, utcDayStart, vendorPrecheck, type AdminPrecheck, type DeclaredSize, type PrecheckGate, type PrecheckRow, type VendorPrecheck,
} from './precheck-rules';
import { PRECHECK_SCHEMA } from './precheck-schema';
import { CapturePrecheckStore } from './precheck-store';

/** A `VendorProfile.id` as `AiClient` accepts it (uuid v7, canonical). */
const VENDOR_PROFILE_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

export const PRECHECK_UNAVAILABLE = { code: 'CAPTURE_PRECHECK_UNAVAILABLE', message: 'The check is not available now.' } as const;

/** The pause between two tries for the vendor's lease; a seam for tests. */
export const PRECHECK_SLEEP = Symbol('PRECHECK_SLEEP');
export type PrecheckSleep = (ms: number) => Promise<void>;

export interface PrecheckRequest {
  vendorId: string;
  userId: string;
  /** The vendor's own live OBJECT product, with its declared size in metres (as `products` stores it). */
  product: { id: string } & DeclaredSize;
  source: PrecheckSource;
  /** The uploaded photos as received (1 or 2 JPEG). */
  photos: readonly Buffer[];
  /** Aborted when the client went away: the call is cut off (and booked by the client) instead of running for nobody. */
  signal?: AbortSignal;
}

/**
 * OC-08c: the pre-check (part 2 of the spec; OC-00 rules 15 to 17). One or two photos, taken before a shoot or as the first
 * frames of a scan, go to `capture-precheck` (Haiku) once; the answer says which route fits the product, why a scan cannot
 * work when it cannot, whether the declared size fits the photo, what to prepare, and which photo views are still missing.
 *
 * It decides nothing: the route is a proposal, a scan blocker is a warning (the client keeps "scan anyway"), and no other
 * route of the API reads a pre-check to refuse anything. On any failure the client shows "the check is not available now".
 * The photos are held in memory for the call and never stored.
 */
@Injectable()
export class CapturePrecheckService {
  private readonly log = new Logger(CapturePrecheckService.name);

  constructor(
    private readonly store: CapturePrecheckStore,
    private readonly ai: AiClient,
    private readonly evidence: CaptureEvidenceService,
    private readonly config: AppConfigService,
    @Inject(PRECHECK_SLEEP) private readonly sleep: PrecheckSleep,
  ) {}

  /** ON only when switched on (`CAPTURE_PRECHECK_ENABLED`), both capture ceilings above 0 and the call deadline long enough. */
  gate(): PrecheckGate {
    return precheckGate({
      enabled: this.config.capturePrecheckEnabled,
      captureBudgetMicroUsd: this.config.aiCapture.monthlyBudgetMicroUsd,
      vendorBudgetMicroUsd: this.config.aiCapture.vendorMonthlyBudgetMicroUsd,
      leaseTtlSeconds: this.config.ai.leaseTtlSeconds,
    });
  }

  /** 503 while the pre-check cannot work; the multipart body is not read then (`CapturePrecheckGateInterceptor`). */
  assertAvailable(): void {
    if (this.gate() !== 'ON') throw new ServiceUnavailableException(PRECHECK_UNAVAILABLE);
  }

  /**
   * Order: everything that costs nothing first (gate, count, consent, the day's cap), then the decode, then the one call.
   *  1. 503 while off; 400 FRAMES_COUNT unless 1 or 2 photos;
   *  2. 400 OBJECT_CAPTURE_CONSENT_REQUIRED / OUTDATED: the caller's own current grant, as the evidence upload requires it
   *     (the consent text covers the pre-check's photos: sent, not kept);
   *  3. 429 CAPTURE_PRECHECK_DAILY_LIMIT at 30 billed ledger rows of this vendor today (`CapturePrecheckStore.callsSince`);
   *  4. each photo through `processFrame` (baseline JPEG, at most 25 megapixels, EXIF dropped, at most 1280 px);
   *  5. the call, retried for a few seconds while the vendor's lease is taken (`AI_BUSY`), then 429 from the AI error filter;
   *  6. the row. A paid answer that cannot be stored is still returned (`id: null`).
   */
  async run(request: PrecheckRequest, now: Date = new Date()): Promise<VendorPrecheck> {
    this.assertAvailable();
    if (request.photos.length < 1 || request.photos.length > PRECHECK_MAX_PHOTOS) {
      throw new BadRequestException({ code: 'FRAMES_COUNT', message: `Attach 1–${PRECHECK_MAX_PHOTOS} photos in the "photos" field.` });
    }
    // A vendor id the client would refuse as a request error (never a real profile's): not available, rather than a 500.
    if (!VENDOR_PROFILE_ID.test(request.vendorId)) throw new ServiceUnavailableException(PRECHECK_UNAVAILABLE);
    await this.evidence.assertObjectCaptureConsent(request.userId);
    if ((await this.store.callsSince(request.vendorId, utcDayStart(now))) >= PRECHECK_VENDOR_DAILY) {
      throw new AiHttpException(429, 'CAPTURE_PRECHECK_DAILY_LIMIT', 'This store has used today\'s checks.', { limit: PRECHECK_VENDOR_DAILY }, secondsToNextUtcDay(now));
    }

    const photos: Buffer[] = [];
    for (const [index, photo] of request.photos.entries()) {
      try {
        photos.push((await processFrame(photo)).data);
      } catch (error) {
        throw frameHttpError(error, index);
      }
    }

    const operationId = `precheck-${randomUUID()}`;
    // The declared size is not sent: it is what the answer's ratio is compared with afterwards.
    const task = precheckTask({ source: request.source, photos: photos.length });
    const result = await this.call(request.signal, () => this.ai.generate<StoredPrecheck>({
      feature: 'capture-precheck',
      vendorId: request.vendorId,
      operationId,
      systemPrefix: PRECHECK_SYSTEM,
      schema: PRECHECK_SCHEMA as Record<string, unknown>,
      messages: [precheckMessage(photos, request.source, task)],
      effort: 'low',
      maxTokens: AI_TOKEN_CAPS['capture-precheck'],
      timeoutMs: precheckCallTimeoutMs(this.config.ai.leaseTtlSeconds),
      // No usable route is an invalid answer: the client books it as `invalid_output` and throws AI_INVALID_OUTPUT.
      parse: (json) => precheckAnswerOf(json, photos.length) ?? (undefined as unknown as StoredPrecheck),
      ...(request.signal ? { signal: request.signal } : {}),
    }));

    const answer = result.data;
    let row: PrecheckRow;
    try {
      row = await this.store.insert({
        productId: request.product.id, vendorId: request.vendorId, requestedById: request.userId, source: request.source, answer,
        promptVersion: PRECHECK_PROMPT_VERSION, model: result.model, aiCallId: result.callId, operationId,
      });
    } catch (error) {
      // Paid for and usable: the vendor gets it now; only the later read of it is lost.
      this.log.error(`Capture pre-check: the answer of ${operationId} could not be stored: ${(error as Error)?.name ?? 'error'}`);
      row = { id: null, source: request.source, ...answer, createdAt: now };
    }
    const view = vendorPrecheck(row, request.product);
    if (!view) throw new ServiceUnavailableException(PRECHECK_UNAVAILABLE);
    return view;
  }

  /** The newest stored pre-check of a product with the size verdict as of now, or null when there is none. Never calls the model. */
  async latest(product: { id: string } & DeclaredSize): Promise<VendorPrecheck | null> {
    const row = await this.store.latest(product.id);
    return row ? vendorPrecheck(row, product) : null;
  }

  /** OC-09 A3: a product's newest pre-checks for an admin (newest first, at most `limit`), with the size compared now. Never calls the model. */
  async adminHistory(product: { id: string } & DeclaredSize, limit: number): Promise<AdminPrecheck[]> {
    return (await this.store.list(product.id, limit)).map((row) => adminPrecheck(row, product));
  }

  /**
   * `AI_BUSY` means the vendor's lease is taken by another capture call of that vendor; nothing was sent or booked. It is tried
   * again a few times before the error is passed on (429 with Retry-After). Every other error is passed on at once. A client
   * that went away ends the waiting: nothing is sent for it.
   */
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
