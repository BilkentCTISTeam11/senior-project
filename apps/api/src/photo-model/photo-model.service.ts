import {
  BadRequestException, ConflictException, ForbiddenException, HttpException, Inject, Injectable, Logger, NotFoundException, ServiceUnavailableException,
} from '@nestjs/common';
import { CHECK_CALIBRATED } from '@keyif/photo-model';
import { missingPhotoSlots } from '@keyif/scene-schema';
import { readFileSync } from 'node:fs';
import { AuditService } from '../audit/audit.service';
import type { UpdateProductDto } from '../catalog/dto/vendor-product.dto';
import { surfaceUpdateData } from '../catalog/surface-spec';
import { CaptureEvidenceService } from '../capture-evidence/capture-evidence.service';
import { PHOTO_MODEL_CONSENT_TEXT_UNRELEASED, PHOTO_MODEL_NOT_OPEN, PHOTO_MODEL_UNAVAILABLE, ProductPhotoSetService } from '../capture-evidence/product-photo-set.service';
import { AppConfigService } from '../config/app-config.service';
import { photoModelListAllows } from '../config/env.schema';
import { AiClient } from '../ai/ai.client';
import { VendorScanCreditsService } from '../billing/vendor-scan-credits.service';
import { PrismaService } from '../prisma/prisma.service';
import { type PhotoModelObject, ReviewObjectError, StorageService } from '../storage/storage.service';
import { CONSENT_POLICY, CONSENT_TEXTS, type ConsentPolicy, type ConsentTexts, isObjectCapturePurposeReleased, objectCaptureRequiredVersion } from '../users/consent';
import { PHOTO_MODEL_CALL_LIMITS, PHOTO_MODEL_FEATURE, PHOTO_MODEL_LEASE_TTL_MS } from './call-limits';
import { PHOTO_MODEL_CREDIT_COST, PhotoModelCreditsExhausted, PhotoModelCreditsExhaustedException, photoModelRoundCost } from './charge';
import { cleanSentence, onlyKeys, parseAnswer, parseCorrectionRound, QUESTIONS_PER_VERSION_MAX, SIZE_MISMATCH_OPTIONS, type CorrectionRefusal } from './correction';
import { PhotoModelAcceptStore } from './accept-store';
import { PhotoModelPause } from './photo-model.pause';
import { PhotoModelRoundStore, type QueueRoundOutcome } from './round-store';
import { isLiveStatus, isPhotoModelEngine, isWorkingStatus, mayStartRound, PHOTO_MODEL_ENGINES, roundReserveMicroUsd, roundsLeft, type PhotoModelCaps, type PhotoModelEngine } from './run-state';
import { PhotoModelRunStore, type EnrolRunOutcome, type PhotoModelVersionRow } from './run-store';
import { PHOTO_MODEL_DETAILED_RUNNER_READY, PHOTO_MODEL_PROMPT_VERSION_DETAILED, photoModelGate, photoModelPromptVersion, type PhotoModelGate } from './runner-rules';
import { isGlbKeyOf, parseRenders, type PhotoModelView } from './storage-keys';
import { VENDOR_CAP_OPTIONS, vendorLimitsOf, vendorRunOf, type VendorPhotoModelView } from './vendor-projection';

/** Moved to its own file in the part 9 review (one instance in `PhotoModelModule`); still exported from here. */
export { PhotoModelPause };

/** What the runner and the start read of a product. */
export interface PhotoModelProduct {
  id: string;
  vendorId: string;
  name: string;
  category: string;
  /** Metres, as declared. */
  width: number;
  depth: number;
  height: number;
  object: boolean;
  vendorApproved: boolean;
}

const notFound = () => new NotFoundException({ code: 'NOT_FOUND', message: 'Not found.' });
const conflict = (code: string, message: string, details?: Record<string, unknown>) => new ConflictException({ code, message, ...(details ? { details } : {}) });
/**
 * A 400 with its field. The exception filter makes `details` of an explicit `details` and otherwise of the extra keys, so
 * `field` alone reaches the client as `details.field`; with details of its own it would be lost (coordinator's request
 * after part 10): `field` is put into `details` too, so every refusal of this service answers `details.field`.
 */
const bad = (code: string, field: string, message: string, details?: Record<string, unknown>) => new BadRequestException({ code, field, message, ...(details ? { details: { field, ...details } } : {}) });
const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

/** OC-17 (spec §4): the body of "build my model". */
export interface StartPhotoModelBody {
  engine?: PhotoModelEngine;
  /** OC-21 B: the vendor's material hint, one line of at most `PHOTO_MODEL_HINT_MAX` characters (cleaned as a correction sentence). */
  hint?: string;
}
export const PHOTO_MODEL_HINT_MAX = 200;

/**
 * OC-17 (spec §4, rev 3.1): reads the start's body, strictly. The route had no body before, and the phone still sends
 * none: a missing body (`undefined` or `null`), an empty one and `{}` all mean "no engine named". Anything else must be an
 * object whose only key is `engine`, one of FAST and DETAILED: 400 PHOTO_MODEL_START_INVALID otherwise (an unknown key
 * included, so a typo never starts the other engine silently).
 */
export function parseStartPhotoModelBody(body: unknown): StartPhotoModelBody {
  const value = body ?? {};
  const invalid = () => bad('PHOTO_MODEL_START_INVALID', 'engine', `Send no body, or { engine?, hint? } with engine one of ${PHOTO_MODEL_ENGINES.join(', ')} and nothing else.`);
  if (!isRecord(value)) throw invalid();
  const keys = Object.keys(value);
  if (keys.some((key) => key !== 'engine' && key !== 'hint')) throw invalid();
  const out: StartPhotoModelBody = {};
  if (Object.hasOwn(value, 'engine')) {
    if (!isPhotoModelEngine(value.engine)) throw invalid();
    out.engine = value.engine;
  }
  // OC-21 B: one line, control and invisible characters out; empty is no hint.
  if (Object.hasOwn(value, 'hint') && value.hint !== null) {
    const hint = typeof value.hint === 'string' ? cleanSentence(value.hint, PHOTO_MODEL_HINT_MAX) : null;
    if (hint === null && !(typeof value.hint === 'string' && value.hint.trim() === '')) {
      throw bad('PHOTO_MODEL_START_INVALID', 'hint', `hint is one line of at most ${PHOTO_MODEL_HINT_MAX} characters.`);
    }
    if (hint) out.hint = hint;
  }
  return out;
}
const ANSWER_ENTRY_KEYS = new Set(['questionId', 'answer']);

/** Part 9: what each refusal of a correction round says (the code is the client's to show). */
export const CORRECTION_REFUSAL_TEXT: Readonly<Record<CorrectionRefusal, string>> = {
  ROUND_INVALID: 'Send { layer, points, baseVersionId? }; each point { text, photo?, render?, counts? } and nothing else.',
  LAYER_INVALID: 'Choose the layer: PARTS or SURFACE.',
  LAYERS_MIXED: 'One round corrects one layer; send the points of another layer as their own round.',
  POINTS_COUNT: 'A round has 1 to 5 points.',
  TEXT_INVALID: 'Each point is one sentence of at most 300 characters.',
  PHOTO_MARK_INVALID: 'A photo mark names a photo of the set and a rectangle inside it (shares 0 to 1).',
  RENDER_MARK_INVALID: 'A render mark names one of the six views of the version being corrected and a rectangle inside it (shares 0 to 1).',
  COUNTS_INVALID: 'Counts are whole numbers from 0 to 99 for LEGS, DOORS, DRAWERS, SHELVES, CUSHIONS, or BARS_AT_MARK with a mark.',
};

/** A size in metres within the product form's bounds (`CreateProductDto`: 0.01 to 20), or null. */
/** OC-17 (spec §17 item 41): how long a failed read of the forma reference is remembered before the file is read again. */
export const FORMA_SPEC_RETRY_MS = 60_000;

function sizeWithin(width: unknown, depth: unknown, height: unknown): { width: number; depth: number; height: number } | null {
  const sides = [width, depth, height];
  if (!sides.every((side) => typeof side === 'number' && Number.isFinite(side) && side >= 0.01 && side <= 20)) return null;
  return { width: width as number, depth: depth as number, height: height as number };
}
const newSizeOf = (value: unknown) => (isRecord(value) && Object.keys(value).every((key) => ['width', 'depth', 'height'].includes(key)) ? sizeWithin(value.width, value.depth, value.height) : null);
/**
 * The scan's size as the product's (D4 "use the scan's size"): the question's flat params hold the footprint's long and short
 * side and the height in millimetres, yaw-free. The long side goes to the larger of the declared width and depth.
 */
function scanSizeOf(params: unknown, declared: { width: number; depth: number }): { width: number; depth: number; height: number } | null {
  if (!isRecord(params)) return null;
  const { scanLongMm, scanShortMm, scanHeightMm } = params;
  if (typeof scanLongMm !== 'number' || typeof scanShortMm !== 'number' || typeof scanHeightMm !== 'number') return null;
  const long = scanLongMm / 1000;
  const short = scanShortMm / 1000;
  return declared.width >= declared.depth ? sizeWithin(long, short, scanHeightMm / 1000) : sizeWithin(short, long, scanHeightMm / 1000);
}

/** PostgreSQL ended this transaction to break a lock cycle (SQLSTATE 40P01); see the database review of part 2b. */
function isDeadlock(error: unknown): boolean {
  const e = error as { code?: unknown; meta?: { code?: unknown }; message?: unknown } | null;
  return e?.code === '40P01' || e?.meta?.code === '40P01' || (typeof e?.message === 'string' && /40P01|deadlock detected/.test(e.message));
}
/** A vendor's write route tries once more on a deadlock rather than answer 500 (account deletion can cross it). */
export async function retryOnDeadlock<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (error instanceof HttpException || !isDeadlock(error)) throw error;
    return work();
  }
}

/** Thrown inside the start's transaction to roll the new run back. */
class StartRefused extends Error {
  constructor(readonly freeAt: Date) { super('PHOTO_MODEL_PREVIOUS_RUN_ENDING'); }
}

/**
 * OC-10a part 7: the photo model job as the routes see it: the gate, the "build my model" start, the cancel, the vendor's
 * projection and the authorised read of a version's files. The runner asks the same gate and reads products through here.
 *
 * Who may: an approved vendor that is named in `PHOTO_MODEL_VENDOR_IDS` (the first opening is the owner's own vendor), on
 * its own OBJECT product. An admin has no route here: an admin sees a photo model only after the vendor accepts a version
 * (part 10).
 */
@Injectable()
export class PhotoModelService {
  private readonly log = new Logger(PhotoModelService.name);

  constructor(
    private readonly config: AppConfigService,
    private readonly prisma: PrismaService,
    private readonly runs: PhotoModelRunStore,
    private readonly rounds: PhotoModelRoundStore,
    private readonly sets: ProductPhotoSetService,
    private readonly evidence: CaptureEvidenceService,
    private readonly storage: StorageService,
    private readonly pause: PhotoModelPause,
    @Inject(CONSENT_POLICY) private readonly policy: ConsentPolicy,
    @Inject(CONSENT_TEXTS) private readonly texts: ConsentTexts,
    private readonly audit: AuditService,
    // Review of part 10 (minor 2): the newest accept's asset, for the vendor's view. Required by Nest DI; optional only for
    // TypeScript, so the hand-built services of the earlier checks keep their arguments.
    private readonly accepts?: PhotoModelAcceptStore,
    // OC-36: the vendor's balance beside the prices, for the view. As `accepts`: required by Nest DI.
    private readonly credits?: VendorScanCreditsService,
    // OC-36: the money ceilings, asked before a round is charged. As `accepts`: required by Nest DI.
    private readonly ai?: AiClient,
  ) {}

  /**
   * OC-36: a round is not charged while a money ceiling (the vendor's, the builds', the capture's or the app's) has no room for
   * its next call: it would only wait, up to the next month. 503 PHOTO_MODEL_PAUSED, as every other pause. A look-ahead that
   * fails lets the round pass; the runner asks again before every call.
   */
  private async assertBudgetRoom(vendorId: string): Promise<void> {
    const crossed = await this.ai?.captureCeilings(PHOTO_MODEL_FEATURE, vendorId, PHOTO_MODEL_CALL_LIMITS.draft.maxTokens).catch(() => null);
    const full = Object.entries(crossed ?? {}).filter(([, over]) => over).map(([name]) => name);
    if (full.length === 0) return;
    this.log.warn(`Photo model: a round of vendor ${vendorId} was refused before it was charged: no room under ${full.join(', ')}.`);
    throw new ServiceUnavailableException({ code: 'PHOTO_MODEL_PAUSED', message: 'Building a model from photos is paused for a while; try again later.' });
  }

  /** ON only when switched on, every ceiling above 0, both private buckets set and the consent text for product photos grantable here. */
  gate(): PhotoModelGate {
    return photoModelGate({
      enabled: this.config.photoModel.enabled,
      // Review of part 7 (minor 6): without the provider's key every call fails as AI_NOT_CONFIGURED, after a run has used
      // one of the product's three starts of the day. The gate says so first: no start, no claim.
      aiKey: this.config.ai.key.trim() !== '',
      captureBudgetMicroUsd: this.config.aiCapture.monthlyBudgetMicroUsd,
      vendorBudgetMicroUsd: this.config.aiCapture.vendorMonthlyBudgetMicroUsd,
      buildBudgetMicroUsd: this.config.aiCapture.buildMonthlyBudgetMicroUsd,
      reviewStorage: this.storage.reviewStorageConfigured,
      evidenceStorage: this.evidence.enabled,
      consentTextReleased: isObjectCapturePurposeReleased(this.texts, this.policy, 'PRODUCT_PHOTOS', this.config.isProduction),
    });
  }

  /** Whether a run can wait for the size (D4): only once `SIZE_MISMATCH` is calibrated. A seam for the checks that drive the wait by hand. */
  sizeQuestionCalibrated: () => boolean = () => CHECK_CALIBRATED.SIZE_MISMATCH;

  /**
   * OC-17 part A1: whether this build can run a DETAILED run at all (`PHOTO_MODEL_DETAILED_RUNNER_READY`, false until part
   * A2). A test replaces it to exercise the DETAILED routes before the runner exists.
   */
  detailedRunnerReady: () => boolean = () => PHOTO_MODEL_DETAILED_RUNNER_READY && this.formaSpec() !== null;

  /**
   * OC-17 part A2 (spec §5.3): the forma language reference the agent's system prompt ends with, read once from
   * `PHOTO_MODEL_FORMA_SPEC_PATH` (the pinned binary's own `forma spec` text; GPL, so it is the deployment's file and not
   * this code's). Null when the path is unset or the file is unreadable, empty, over 64 KiB or not UTF-8: then no vendor
   * is offered DETAILED, and a DETAILED run found anyway fails before any call. Read again after a failure (at most once a
   * minute, `FORMA_SPEC_RETRY_MS`: every product view asks), never after a success: every call of every round must carry the
   * same bytes (the cached prefix; prompt version `sc-1`).
   */
  formaSpec(): string | null {
    if (this.formaSpecText !== null) return this.formaSpecText;
    const path = this.config.photoModel.formaSpecPath;
    if (!path) return null;
    if (this.formaSpecFailedAt !== null && Date.now() - this.formaSpecFailedAt < FORMA_SPEC_RETRY_MS) return null;
    try {
      const bytes = readFileSync(path);
      if (bytes.length >= 200 && bytes.length <= 64 * 1024) {
        this.formaSpecText = new TextDecoder('utf-8', { fatal: true }).decode(bytes).trim();
        this.formaSpecFailedAt = null;
        return this.formaSpecText;
      }
    } catch {
      // Unreadable or not UTF-8: as a file of the wrong size.
    }
    this.formaSpecFailedAt = Date.now();
    return null;
  }
  private formaSpecText: string | null = null;
  private formaSpecFailedAt: number | null = null;

  /** D11: the product's caps over all of its runs. */
  get caps(): PhotoModelCaps {
    return { maxRounds: this.config.photoModel.maxRounds, productBudgetMicroUsd: this.config.photoModel.productBudgetMicroUsd,
      vendorDailyBudgetMicroUsd: this.config.photoModel.vendorDailyBudgetMicroUsd };
  }

  /** The OBJECT_CAPTURE version a photo set's uploader must hold for the set to be built from (2). */
  get requiredConsentVersion(): number {
    return objectCaptureRequiredVersion(this.policy, 'PRODUCT_PHOTOS');
  }

  isVendorAllowed(vendorId: string): boolean {
    return photoModelListAllows(this.config.photoModel.allowedVendorIds, vendorId);
  }

  /** OC-17 (spec §4): DETAILED is switched on and opened for this vendor (`PHOTO_MODEL_DETAILED_ENABLED`, `…_VENDOR_IDS`), whatever a pause says. */
  private isDetailedOpen(vendorId: string): boolean {
    const { detailedEnabled, detailedVendorIds } = this.config.photoModel;
    return this.detailedRunnerReady() && detailedEnabled === true && photoModelListAllows(detailedVendorIds ?? [], vendorId);
  }

  /**
   * OC-17 (spec §2.3, §4): the engines this vendor may start a run with NOW, the default first. DETAILED is offered (and is
   * the default) while it is switched on, opened for the vendor and not paused (a worker's SCULPT_UNAVAILABLE pauses it for
   * 30 minutes); FAST is always offered. So a start that names no engine (the phone's) is DETAILED for an opened vendor.
   * While this build has no DETAILED runner (`detailedRunnerReady`, part A2) the answer is FAST only for everybody.
   */
  enginesFor(vendorId: string): PhotoModelEngine[] {
    return this.isDetailedOpen(vendorId) && Date.now() >= this.pause.detailedStartsPausedUntil ? ['DETAILED', 'FAST'] : ['FAST'];
  }

  /**
   * OC-17 (spec §4): the engine of a new run. None named: the vendor's default (`enginesFor`). FAST named: FAST. DETAILED
   * named while it may not start: 503 PHOTO_MODEL_PAUSED when only a pause stands in the way (try again later), else 409
   * PHOTO_MODEL_ENGINE_UNAVAILABLE (it is off or not opened for this vendor; the client offers what `engines` lists).
   */
  private engineOfStart(vendorId: string, asked: PhotoModelEngine | undefined): PhotoModelEngine {
    const offered = this.enginesFor(vendorId);
    if (asked === undefined) return offered[0] ?? 'FAST';
    if (offered.includes(asked)) return asked;
    if (this.isDetailedOpen(vendorId)) {
      throw new ServiceUnavailableException({ code: 'PHOTO_MODEL_PAUSED', message: 'Building a detailed model is paused for a while; try again later.' });
    }
    throw conflict('PHOTO_MODEL_ENGINE_UNAVAILABLE', 'This kind of model cannot be started for this product now.');
  }

  /**
   * The locks of every route, in this order: the switch (503 PHOTO_MODEL_UNAVAILABLE), then the vendor list (403
   * PHOTO_MODEL_NOT_OPEN). A start also needs the whole gate: the consent text released (503
   * PHOTO_MODEL_CONSENT_TEXT_UNRELEASED), the ceilings and the buckets (503 PHOTO_MODEL_UNAVAILABLE, the reason is not the
   * vendor's concern). Reading and cancelling work while a ceiling is 0: the rows wait and the vendor still sees them.
   */
  assertOpen(vendorId: string, kind: 'read' | 'start'): void {
    if (!this.config.photoModel.enabled) throw new ServiceUnavailableException(PHOTO_MODEL_UNAVAILABLE);
    if (!this.isVendorAllowed(vendorId)) throw new ForbiddenException(PHOTO_MODEL_NOT_OPEN);
    if (kind === 'read') return;
    const gate = this.gate();
    if (gate === 'CONSENT_TEXT_UNRELEASED') throw new ServiceUnavailableException(PHOTO_MODEL_CONSENT_TEXT_UNRELEASED);
    if (gate !== 'ON') throw new ServiceUnavailableException(PHOTO_MODEL_UNAVAILABLE);
  }

  /** The product as a run needs it, or null when it is gone or deleted. */
  async product(productId: string): Promise<PhotoModelProduct | null> {
    const row = await this.prisma.product.findFirst({
      where: { id: productId, deletedAt: null },
      select: { id: true, vendorId: true, name: true, width: true, depth: true, height: true, kind: true, category: { select: { name: true } }, vendor: { select: { status: true } } },
    });
    if (!row) return null;
    return {
      id: row.id, vendorId: row.vendorId, name: row.name, category: row.category.name, width: row.width, depth: row.depth, height: row.height,
      object: row.kind === 'OBJECT', vendorApproved: row.vendor.status === 'APPROVED',
    };
  }

  /**
   * "Build my model" (owner answer 1: nothing starts by itself). The caller has shown that the product is the vendor's own
   * OBJECT product. In this order, nothing written before the last step:
   *  1. the locks of `assertOpen('start')`, and no pause (503 PHOTO_MODEL_PAUSED: Blender or the provider's configuration);
   *  2. a declared size (409 PRODUCT_SIZE_REQUIRED);
   *  3. the product's live photo set, complete and with every required view (409 PHOTO_SET_REQUIRED, PHOTO_SET_BUSY,
   *     PHOTO_SLOTS_MISSING);
   *  4. consent: the caller's own OBJECT_CAPTURE grant of text version 2 or later (400 OBJECT_CAPTURE_CONSENT_REQUIRED /
   *     OUTDATED), and the set's uploader's (409 PHOTO_SET_CONSENT_OUTDATED: the photos must be uploaded again);
   *  5. plan rule 32(f) (2026-11-16): object capture and the photo route are separate workflows, so the product's scan is
   *     not looked up and never measures the run: the declared size of step 2 is the run's measurement (`scanAssetId` is
   *     always null; the column stays for runs stored before);
   *  6. the enrolment, which holds the product lock: the day's caps (3 runs per product, 10 per vendor), the product's
   *     spend cap, one live run per product (409 PHOTO_MODEL_DAY_LIMIT, PHOTO_MODEL_PRODUCT_LIMIT, PHOTO_MODEL_RUN_EXISTS);
   *     and, in the same transaction, no start while a call of the product's previous run may still be in flight (409
   *     PHOTO_MODEL_PREVIOUS_RUN_ENDING with `retryAt`: such a call is not in the ledger yet, so the caps would not see it).
   */
  async start(input: { vendorId: string; productId: string; userId: string; engine?: PhotoModelEngine; hint?: string }): Promise<VendorPhotoModelView> {
    this.assertOpen(input.vendorId, 'start');
    if (Date.now() < this.pause.startsPausedUntil) {
      throw new ServiceUnavailableException({ code: 'PHOTO_MODEL_PAUSED', message: 'Building a model from photos is paused for a while; try again later.' });
    }
    // OC-17 (spec §2.3, §4): the engine is fixed here, before anything is read: DETAILED by default for an opened vendor.
    const engine = this.engineOfStart(input.vendorId, input.engine);
    const product = await this.product(input.productId);
    if (!product || product.vendorId !== input.vendorId || !product.object) throw notFound();
    if (![product.width, product.depth, product.height].every((side) => Number.isFinite(side) && side > 0)) {
      throw conflict('PRODUCT_SIZE_REQUIRED', 'Enter the product\'s width, depth and height first.');
    }
    const set = await this.sets.liveSetOfProduct(product.id);
    if (!set) throw conflict('PHOTO_SET_REQUIRED', 'Upload the product\'s photos first.');
    if (set.leased) throw conflict('PHOTO_SET_BUSY', 'Photos are being added to the set; try again when the upload has finished.');
    const missing = missingPhotoSlots(set.slots);
    if (missing.length > 0) throw conflict('PHOTO_SLOTS_MISSING', 'A front, a diagonal and a side view are required.', { missing });
    await this.evidence.assertObjectCaptureConsent(input.userId, 'PRODUCT_PHOTOS');
    if (!(await this.setConsentHolds(set))) {
      throw conflict('PHOTO_SET_CONSENT_OUTDATED', 'The consent these photos were uploaded under no longer covers building a model; upload them again.');
    }

    await this.assertBudgetRoom(input.vendorId);

    // Review of part 7 (minor 1): a live run of the product whose files are already due (its set ended) is ended HERE, in a
    // statement that commits. `enrol` would end it inside the transaction below, and a refusal after that (a call of that run
    // may still be in flight) would roll the end back: the run would be live and due again, every later start would end it
    // afresh and be refused afresh. Ended first, its end stays and the wait is counted from one moment.
    await retryOnDeadlock(() => this.runs.endDueRunsOfProduct(product.id));

    let outcome: EnrolRunOutcome;
    try {
      outcome = await retryOnDeadlock(() => this.prisma.$transaction(async (tx) => {
        const enrolled = await this.runs.enrol({
          productId: product.id, vendorId: input.vendorId, evidenceId: set.id, startedById: input.userId, scanAssetId: null,
          // Part 8b: `pm-8` while the frame layer is measured against the photos (`PHOTO_MODEL_FRAME_FROM_PHOTOS`), else `pm-4`.
          // OC-17: the script agent's prompt for a DETAILED run: `sc-4f`, or the version the deployment selects (OC-27 §4.2a, OC-31).
          promptVersion: engine === 'DETAILED' ? (this.config.photoModel.detailedPromptVersion ?? PHOTO_MODEL_PROMPT_VERSION_DETAILED) : photoModelPromptVersion(this.config.photoModel.frameFromPhotos === true),
          caps: this.caps, engine, materialHint: input.hint ?? null,
        }, tx);
        if (enrolled.kind !== 'INSERTED') return enrolled;
        const freeAt = await this.runs.callMayBeInFlightUntil(product.id, Math.ceil(PHOTO_MODEL_LEASE_TTL_MS / 1000), tx);
        if (freeAt) throw new StartRefused(freeAt);
        return enrolled;
      }));
    } catch (error) {
      // OC-17 B4 (spec §4): the first round could not be paid; the transaction rolled back, so no run was started.
      if (error instanceof PhotoModelCreditsExhausted) throw new PhotoModelCreditsExhaustedException(error.credits);
      if (!(error instanceof StartRefused)) throw error;
      throw conflict('PHOTO_MODEL_PREVIOUS_RUN_ENDING', 'The previous run of this product is still ending; try again in a few minutes.', { retryAt: error.freeAt.toISOString() });
    }
    switch (outcome.kind) {
      case 'INSERTED': return this.view(input.vendorId, product.id);
      case 'DAY_CAPPED': throw conflict('PHOTO_MODEL_DAY_LIMIT', 'Today\'s number of new model runs is used up; try again tomorrow.');
      case 'DAY_PAUSED':
        this.log.warn(`Photo model: a start of vendor ${input.vendorId} was refused until tomorrow (${outcome.reason}).`);
        throw new ServiceUnavailableException({ code: 'PHOTO_MODEL_PAUSED', message: 'Building a model from photos is paused for a while; try again later.' });
      case 'PRODUCT_CAPPED': throw conflict('PHOTO_MODEL_PRODUCT_LIMIT', 'This product has used what it may; accept a version or ask the team.');
      case 'CONFLICT': throw conflict('PHOTO_MODEL_RUN_EXISTS', 'This product already has a model run.');
      case 'NO_SET': throw conflict('PHOTO_SET_REQUIRED', 'Upload the product\'s photos first.');
      case 'SCAN_INVALID': throw conflict('PHOTO_MODEL_RUN_EXISTS', 'The product changed while the run was started; try again.');
      case 'NO_PRODUCT': throw notFound();
      case 'CREDITS_EXHAUSTED': throw new PhotoModelCreditsExhaustedException(outcome.credits);
    }
  }

  /**
   * D3: a set may be built from only while the person who uploaded it still holds an OBJECT_CAPTURE grant of the version
   * product photos need. Asked at the start and by the runner at every claim.
   */
  async setConsentHolds(set: { uploadedById: string | null; consentVersion: number }): Promise<boolean> {
    if (set.uploadedById === null || set.consentVersion < this.requiredConsentVersion) return false;
    try {
      await this.evidence.assertObjectCaptureConsent(set.uploadedById, 'PRODUCT_PHOTOS');
      return true;
    } catch (error) {
      if (error instanceof HttpException && error.getStatus() === 400) return false;
      throw error;
    }
  }

  /**
   * The vendor cancels the product's live run. Its files go with the purge (after the grace). Refused while an asset made
   * from one of its versions waits for an admin (409 PHOTO_MODEL_IN_REVIEW; part 10 makes such assets).
   */
  async cancel(input: { vendorId: string; productId: string }): Promise<VendorPhotoModelView> {
    this.assertOpen(input.vendorId, 'read');
    const run = await this.runs.liveRunForVendor(input.vendorId, input.productId);
    if (!run) throw conflict('PHOTO_MODEL_NO_RUN', 'This product has no model run to cancel.');
    if (await this.runs.hasAssetInReview(run.id)) throw conflict('PHOTO_MODEL_IN_REVIEW', 'A model of this run is being reviewed; it cannot be cancelled now.');
    const cancelled = await retryOnDeadlock(() => this.runs.cancelForVendor(input.vendorId, run.id));
    if (!cancelled) {
      // Review of 82ad7418 (m8): the statement asks again whether an accepted model is on its way, in review or approved; say
      // which refusal it was rather than "no run".
      if (await this.runs.hasAssetInReview(run.id)) throw conflict('PHOTO_MODEL_IN_REVIEW', 'A model of this run is being reviewed; it cannot be cancelled now.');
      if (await this.runs.liveRunForVendor(input.vendorId, input.productId)) {
        throw conflict('PHOTO_MODEL_RUN_ENDING', 'The model of this run was approved; the run is ending.');
      }
      throw conflict('PHOTO_MODEL_NO_RUN', 'This product has no model run to cancel.');
    }
    return this.view(input.vendorId, input.productId);
  }

  /**
   * `GET photo-model`: the product's newest run as its vendor sees it (`vendor-projection.ts`), or `run: null`. Part 9: the
   * run's rounds (the vendor's own sentences and answers back to them, and the version each round made) and the caps in
   * words (`limits`).
   */
  async view(vendorId: string, productId: string): Promise<VendorPhotoModelView> {
    this.assertOpen(vendorId, 'read');
    const run = (await this.runs.liveRunForVendor(vendorId, productId)) ?? (await this.runs.latestRunForVendor(vendorId, productId));
    const usage = await this.runs.productUsage(productId);
    // OC-17 (spec §4): the reserve held back under the product cap is the run's engine's; without a run, that of the engine
    // a start without a body would get (`engines[0]`: FAST's 0.66 USD as before unless DETAILED is this vendor's default).
    const engines = this.enginesFor(vendorId);
    const engine: PhotoModelEngine = run?.engine ?? engines[0] ?? 'FAST';
    // OC-17 part A5: with a live run, the next round is a revision (the DETAILED revision reserve); without one (or after an
    // ended run), a start.
    const revision = run ? isLiveStatus(run.status) : false;
    const left = roundsLeft(usage, this.caps, engine, revision);
    const spendUsedUp = usage.spentMicroUsd > this.caps.productBudgetMicroUsd - roundReserveMicroUsd(engine, revision);
    const start = mayStartRound('CORRECTION', usage, this.caps, engine, revision);
    // OC-36: what a round costs and what the vendor has, shown before anything is started.
    const balance = (await this.credits?.balance(vendorId))?.balance ?? 0;
    const startPrices = { FAST: PHOTO_MODEL_CREDIT_COST.FAST, DETAILED: PHOTO_MODEL_CREDIT_COST.DETAILED };
    if (!run) return { run: null, engines, roundsLeft: left, canStart: true, credits: { balance, start: startPrices, correction: PHOTO_MODEL_CREDIT_COST.FIRST_REVISION }, limits: vendorLimitsOf({ roundsLeft: left, start, spendUsedUp, run: null, versions: [] }) };
    const [versions, questions, corrections, answered, inReview, accepted] = await Promise.all([
      this.runs.versionsForVendor(vendorId, run.id), this.rounds.questionsForVendor(vendorId, run.id, 'OPEN'),
      this.rounds.correctionsForVendor(vendorId, run.id), this.rounds.questionsForVendor(vendorId, run.id, 'ANSWERED'),
      this.runs.hasAssetInReview(run.id), this.accepts?.newestOfRun(run.id) ?? Promise.resolve(null),
    ]);
    const view = vendorRunOf(productId, run, versions, questions, {
      corrections, answered, inReview, acceptedModelStatus: accepted?.status ?? null, acceptedVersionId: accepted?.versionId ?? null, acceptedModelTurnedDownBy: accepted?.turnedDownBy ?? null,
      // OC-27: test stacks only; off, the view has no `failureClass`.
      testStackReasons: this.config.photoModel.testStackReasons === true,
    });
    // Review of 82ad7418 (P1, P2): the caps' `canCorrect` knows what the run's projection knows: a model in review, or an
    // approved one (the approve ends the run in its transaction; this covers a run still live in the database).
    const limits = vendorLimitsOf({ roundsLeft: left, start, spendUsedUp, run, versions, inReview, approved: accepted?.status === 'VALIDATED' });
    // Coordinator's item after f4e04259: "no live run", as the field says. It was `!canCancel`, which read true while a
    // model was on its way, in review or approved-and-ending (the run is live then, only its cancel is refused). The start
    // itself refuses a second live run under the product lock (`enrol`: the partial unique index, 409 PHOTO_MODEL_RUN_EXISTS).
    // The same count `queueRound` charges by. After an ended run the next correction is a new run's first.
    const priorRevisions = revision ? versions.filter((version) => (version.origin === 'CORRECTION' || version.origin === 'ANSWER') && version.status === 'READY').length : 0;
    const correction = photoModelRoundCost({ origin: 'CORRECTION', engine, priorRevisions })?.credits ?? 0;
    return { run: view, engines, roundsLeft: left, canStart: !isLiveStatus(run.status), credits: { balance, start: startPrices, correction }, limits };
  }

  // ------------------------------------------------------------------------------------------- part 9: later rounds

  /**
   * What every route that queues a round asks first, in this order: the whole gate (`assertOpen('start')`: these routes
   * lead to paid calls), no pause (503 PHOTO_MODEL_PAUSED: a known-down Blender would eat a capped round), the product's
   * live run (409 PHOTO_MODEL_NO_RUN), and the caller's own consent (D3: the vendor's sentences and answers are sent to the
   * model under OBJECT_CAPTURE version 2; 400 OBJECT_CAPTURE_CONSENT_REQUIRED / OUTDATED).
   */
  private async roundPreconditions(input: { vendorId: string; productId: string; userId: string }) {
    this.assertOpen(input.vendorId, 'start');
    if (Date.now() < this.pause.startsPausedUntil) {
      throw new ServiceUnavailableException({ code: 'PHOTO_MODEL_PAUSED', message: 'Building a model from photos is paused for a while; try again later.' });
    }
    const run = await this.runs.liveRunForVendor(input.vendorId, input.productId);
    if (!run) throw conflict('PHOTO_MODEL_NO_RUN', 'This product has no model run.');
    await this.assertBudgetRoom(input.vendorId);
    // OC-17 (spec §4, §5.7): a round of a DETAILED run needs the sculpt sandbox; while DETAILED starts are paused (a worker's
    // SCULPT_UNAVAILABLE) it is not queued either, so a known-down sandbox cannot eat a capped round. FAST runs go on.
    if (run.engine === 'DETAILED' && Date.now() < this.pause.detailedStartsPausedUntil) {
      throw new ServiceUnavailableException({ code: 'PHOTO_MODEL_PAUSED', message: 'Building a detailed model is paused for a while; try again later.' });
    }
    // Review of part 9 (M5): as cancel and replace, nothing changes a run whose accepted model waits for an admin (the
    // store asks again under the run's lock: `queueRound`'s IN_REVIEW).
    if (await this.runs.hasAssetInReview(run.id)) throw conflict('PHOTO_MODEL_IN_REVIEW', 'A model of this run is being reviewed; it cannot be changed now.');
    await this.evidence.assertObjectCaptureConsent(input.userId, 'PRODUCT_PHOTOS');
    return run;
  }

  /**
   * Review of part 9 (B1): whether a round's author (who wrote a correction or gave an answer) still holds an OBJECT_CAPTURE
   * grant of the version product photos need. Asked by the runner right before every call that would send their words.
   */
  async authorConsentHolds(userId: string): Promise<boolean> {
    try {
      await this.evidence.assertObjectCaptureConsent(userId, 'PRODUCT_PHOTOS');
      return true;
    } catch (error) {
      if (error instanceof HttpException && error.getStatus() === 400) return false;
      throw error;
    }
  }

  /** The store's refusal of a round, as the route answers it. */
  private roundRefused(outcome: Exclude<QueueRoundOutcome, { kind: 'QUEUED' }>): never {
    switch (outcome.kind) {
      case 'NOT_IDLE':
        if (outcome.status !== null && isWorkingStatus(outcome.status)) throw conflict('PHOTO_MODEL_WORKING', 'A round is being worked on; wait until its model is shown.');
        throw conflict('PHOTO_MODEL_NO_RUN', 'This product has no model run that takes a round.');
      case 'RUN_ENDING': throw conflict('PHOTO_MODEL_RUN_ENDING', 'The photos of this run have ended; its model files are about to be deleted.');
      case 'DAY_PAUSED': throw new ServiceUnavailableException({ code: 'PHOTO_MODEL_PAUSED', message: 'Building a model from photos is paused for a while; try again later.' });
      case 'IN_REVIEW': throw conflict('PHOTO_MODEL_IN_REVIEW', 'A model of this run is being reviewed; it cannot be changed now.');
      case 'CAPPED':
        throw conflict('PHOTO_MODEL_CAP_REACHED', 'This product has used its rounds. Accept a version that exists, or ask the team.', { reason: outcome.reason, options: [...VENDOR_CAP_OPTIONS] });
      case 'BASE_INVALID': throw bad('BASE_INVALID', 'baseVersionId', 'The version to correct is not a model of this run that can be looked at.');
      case 'MARK_INVALID': throw bad('RENDER_MARK_INVALID', 'points', 'A mark is on a view of a version that is not this round\'s.');
      case 'ANSWERS_INVALID': throw bad('ANSWERS_INVALID', 'answers', 'An answer is not one of the open questions, or does not fit it.');
      // OC-17 B4 (spec §4): a revision that could not be paid; nothing was queued or charged.
      case 'CREDITS_EXHAUSTED': throw new PhotoModelCreditsExhaustedException(outcome.credits);
    }
  }

  /**
   * POST a correction round (spec D6): 1 to 5 points of ONE layer, made into ONE new version. Validated by
   * `parseCorrectionRound` against the live set's size; a FRAME round runs as the frame layer or, where D4's condition does not
   * hold, as PARTS (part 8, the runner decides); the base is the given version or the newest rendered one, and must
   * be a rendered version of the run whose files exist; a render mark must be on one of the base's six views. Rectangles
   * are shares of the photo or the render and are only ever used to cut them. Then `queueRound` (the run's lock, the caps,
   * the base, the marks), once more on a deadlock.
   */
  async queueCorrection(input: { vendorId: string; productId: string; userId: string; body: unknown }): Promise<VendorPhotoModelView> {
    const run = await this.roundPreconditions(input);
    const set = await this.sets.liveSetOfProduct(input.productId);
    if (!set || set.id !== run.evidenceId) throw conflict('PHOTO_MODEL_RUN_ENDING', 'The photos of this run have ended; its model files are about to be deleted.');
    const parsed = parseCorrectionRound(input.body, { frameCount: set.frameCount });
    if (!parsed.ok) throw bad(parsed.code, 'points', CORRECTION_REFUSAL_TEXT[parsed.code], parsed.point === undefined ? undefined : { point: parsed.point });
    // OC-17 (spec §2.9, §4): a revision of a DETAILED run is ONE sentence and nothing else: layer PARTS, one point, no mark
    // on a photo or a render and no counts (the agent re-reads the photos itself). Anything else is refused, not trimmed.
    if (run.engine === 'DETAILED') {
      const [only] = parsed.points;
      if (parsed.layer !== 'PARTS' || parsed.points.length !== 1 || !only || only.photo !== null || only.render !== null || only.counts !== null) {
        throw bad('CORRECTION_DETAILED_TEXT_ONLY', 'points', 'A change to a detailed model is one sentence: send { layer: "PARTS", points: [{ text }] } without marks or counts.');
      }
    }
    // Part 8 (D6): a FRAME correction is taken like any other. The runner decides at PREPARE whether it runs as the frame layer
    // (D4's condition on the base draft and the run's scan) or as a PARTS round, and the version says which.
    const base = await this.baseVersion(input.vendorId, run.id, (input.body as { baseVersionId?: unknown }).baseVersionId);
    const offBase = parsed.points.findIndex((point) => point.render !== null && point.render.versionId !== base.id);
    if (offBase >= 0) {
      throw bad('RENDER_MARK_INVALID', 'points', 'A render mark must be on one of the six views of the version being corrected.', { point: offBase + 1 });
    }
    const outcome = await retryOnDeadlock(() => this.rounds.queueRound({
      vendorId: input.vendorId, runId: run.id, createdById: input.userId, caps: this.caps,
      round: { origin: 'CORRECTION', layer: parsed.layer, baseVersionId: base.id, points: parsed.points },
    }));
    if (outcome.kind !== 'QUEUED') this.roundRefused(outcome);
    return this.view(input.vendorId, input.productId);
  }

  /**
   * POST answers (spec D7): the answers of one sitting to open questions of the run's NEWEST rendered version are one round
   * (origin ANSWER). Each must name an open question of that version once, and fit its kind and options (`parseAnswer`: a
   * count 0 to 99, one of the options, yes or no, a sentence cleaned and capped like a correction's and never a rating). A
   * check's question and a model's are answered the same way. The size question is answered by its own route.
   */
  async answerQuestions(input: { vendorId: string; productId: string; userId: string; body: unknown }): Promise<VendorPhotoModelView> {
    const run = await this.roundPreconditions(input);
    // OC-17 (spec §2.9, §4): the DETAILED engine asks no questions, so a DETAILED run takes no answers round.
    if (run.engine === 'DETAILED') throw conflict('PHOTO_MODEL_ENGINE_NO_ANSWERS', 'A detailed model has no questions to answer; send a change as one sentence instead.');
    const body = isRecord(input.body) ? input.body : null;
    const entries = body && Array.isArray(body.answers) ? body.answers : null;
    if (!body || !entries || entries.length < 1 || entries.length > QUESTIONS_PER_VERSION_MAX || Object.keys(body).some((key) => key !== 'answers' && key !== 'versionId')) {
      throw bad('ANSWERS_INVALID', 'answers', `Send 1 to ${QUESTIONS_PER_VERSION_MAX} answers.`);
    }
    const versions = (await this.runs.versionsForVendor(input.vendorId, run.id)).filter((version) => version.status === 'READY').sort((a, b) => b.n - a.n);
    const newest = versions[0];
    if (!newest || (body.versionId !== undefined && body.versionId !== newest.id)) throw bad('BASE_INVALID', 'versionId', 'Only the questions of the newest model are answered.');
    const open = (await this.rounds.questionsForVendor(input.vendorId, run.id, 'OPEN')).filter((question) => question.versionId === newest.id);
    const answers: { questionId: string; answer: unknown }[] = [];
    for (const entry of entries) {
      // Review of part 9 (minor 7): an entry is exactly `{ questionId, answer }`.
      if (!isRecord(entry) || typeof entry.questionId !== 'string' || !onlyKeys(entry, ANSWER_ENTRY_KEYS)) throw bad('ANSWERS_INVALID', 'answers', 'Each answer is { questionId, answer }.');
      const question = open.find((candidate) => candidate.id === entry.questionId);
      if (!question || answers.some((done) => done.questionId === question.id)) throw bad('QUESTION_UNKNOWN', 'answers', 'An answer names a question that is not open on the newest model.', { questionId: entry.questionId });
      if (!parseAnswer(question, entry.answer)) throw bad('ANSWER_INVALID', 'answers', 'An answer does not fit its question.', { questionId: question.id });
      answers.push({ questionId: question.id, answer: entry.answer });
    }
    const outcome = await retryOnDeadlock(() => this.rounds.queueRound({
      vendorId: input.vendorId, runId: run.id, createdById: input.userId, caps: this.caps, round: { origin: 'ANSWER', baseVersionId: newest.id, answers },
    }));
    if (outcome.kind !== 'QUEUED') this.roundRefused(outcome);
    return this.view(input.vendorId, input.productId);
  }

  /**
   * POST the size answer (D4, the one waiting rule): the run waits at SIZE_QUESTION. KEEP_ENTERED leaves the size;
   * USE_SCAN takes the scan's (its long and short footprint sides go to the larger and the smaller of the declared width and
   * depth, as declared: the scan does not know which side is the width); NEW_SIZE takes `size` (metres, 0.01 to 20, the
   * product form's bounds). A changed size goes through the product's own update rules (`surfaceUpdateData`: an opening's
   * spec is checked against it) in the transaction that answers the question, so `process-asset` and the listing read the
   * same size the run continues with. Not a round: nothing is counted.
   */
  async answerSize(input: { vendorId: string; productId: string; userId: string; body: unknown }): Promise<VendorPhotoModelView> {
    // Review of part 9 (minor 1): no run can wait for the size until the size check is calibrated; until then the route
    // answers 409 PHOTO_MODEL_NOT_WAITING before anything is read. What must be built before calibration is switched on is
    // in the spec's "As built in part 9" (the product form's rules a size change must pass).
    if (!this.sizeQuestionCalibrated()) throw conflict('PHOTO_MODEL_NOT_WAITING', 'This run is not waiting for the size.');
    const run = await this.roundPreconditions(input);
    if (run.status !== 'WAITING_VENDOR') throw conflict('PHOTO_MODEL_NOT_WAITING', 'This run is not waiting for the size.');
    const body = isRecord(input.body) ? input.body : {};
    const choice = SIZE_MISMATCH_OPTIONS.find((option) => option === body.choice);
    if (!choice || Object.keys(body).some((key) => key !== 'choice' && key !== 'size')) throw bad('SIZE_ANSWER_INVALID', 'choice', 'Choose KEEP_ENTERED, USE_SCAN or NEW_SIZE.');
    const question = (await this.rounds.questionsForVendor(input.vendorId, run.id, 'OPEN')).find((candidate) => candidate.code === 'SIZE_MISMATCH');
    if (!question) throw conflict('PHOTO_MODEL_NOT_WAITING', 'This run is not waiting for the size.');
    const current = await this.prisma.product.findFirst({ where: { id: input.productId, vendorId: input.vendorId, deletedAt: null }, include: { surface: true, opening: true, paramSpec: true } });
    if (!current) throw notFound();
    const size = choice === 'KEEP_ENTERED' ? null : choice === 'USE_SCAN' ? scanSizeOf(question.params, current) : newSizeOf(body.size);
    if (choice !== 'KEEP_ENTERED' && !size) {
      throw bad(choice === 'USE_SCAN' ? 'SIZE_SCAN_UNKNOWN' : 'SIZE_INVALID', 'size', 'Width, depth and height in metres, each from 0.01 to 20.');
    }
    await retryOnDeadlock(() => this.prisma.$transaction(async (tx) => {
      if (size) {
        const { fields } = surfaceUpdateData(current, size as UpdateProductDto);
        await tx.product.update({ where: { id: current.id }, data: { width: fields.width, depth: fields.depth, height: fields.height } });
      }
      const answered = await this.runs.answerSizeQuestion({ vendorId: input.vendorId, runId: run.id, answer: { choice }, answeredById: input.userId }, tx);
      if (!answered) throw conflict('PHOTO_MODEL_NOT_WAITING', 'This run is not waiting for the size.');
    }));
    return this.view(input.vendorId, input.productId);
  }

  /** The base of a correction: the given version or the newest rendered one; a rendered version of the run whose files exist. */
  private async baseVersion(vendorId: string, runId: string, given: unknown): Promise<PhotoModelVersionRow> {
    const ready = (await this.runs.versionsForVendor(vendorId, runId)).filter((version) => version.status === 'READY' && !version.filesPurged).sort((a, b) => b.n - a.n);
    const base = given === undefined || given === null ? ready[0] : ready.find((version) => version.id === given);
    if (!base) throw bad('BASE_INVALID', 'baseVersionId', 'The version to correct is not a model of this run that can be looked at.');
    return base;
  }

  /**
   * Part 9: the admin resets the product's caps (D11, orchestrator's choice 4 of part 2b): every run records what it had
   * used as forgiven; the ledger is not touched. Audited in the same transaction (`photo_model.caps_reset`). Not gated by
   * the switch: a reset changes no run's state and sends nothing.
   */
  async resetCaps(input: { productId: string; adminId: string }): Promise<{ productId: string; runs: number; roundsLeft: number }> {
    const product = await this.prisma.product.findUnique({ where: { id: input.productId }, select: { id: true, name: true } });
    if (!product) throw notFound();
    const runs = await retryOnDeadlock(() => this.prisma.$transaction(async (tx) => {
      const before = await this.runs.productUsage(product.id, tx);
      const changed = await this.runs.resetProductCaps(product.id, tx);
      await this.audit.record({
        actorId: input.adminId, action: 'photo_model.caps_reset', targetType: 'Product', targetId: product.id, targetLabel: product.name,
        metadata: { runs: changed, roundsUsedBefore: before.roundsUsed, spentMicroUsdBefore: before.spentMicroUsd.toString() },
      }, tx);
      return changed;
    }));
    return { productId: product.id, runs, roundsLeft: roundsLeft(await this.runs.productUsage(product.id), this.caps) };
  }

  /**
   * One file of a rendered version, for its vendor only: one of the six renders, or the normalised GLB. The version must be
   * a READY version of the LIVE run of this vendor's product, with files that still exist; the key is the row's own and is
   * checked against the run and the version again by the storage read. Anything else is 404 (no hint which part failed).
   * The run is looked at before and after the read, so no byte leaves for a run that ended meanwhile.
   */
  async readFile(input: { vendorId: string; productId: string; versionId: string; file: { render: PhotoModelView } | 'glb' }): Promise<PhotoModelObject> {
    this.assertOpen(input.vendorId, 'read');
    const run = await this.runs.liveRunForVendor(input.vendorId, input.productId);
    if (!run) throw notFound();
    const version = (await this.runs.versionsForVendor(input.vendorId, run.id)).find((candidate) => candidate.id === input.versionId);
    if (!version || version.status !== 'READY' || version.filesPurged) throw notFound();
    const { file } = input;
    const key = file === 'glb'
      ? (isGlbKeyOf(version.glbKey, version) ? version.glbKey : null)
      : parseRenders(version.renders, version)?.find((render) => render.view === file.render)?.key ?? null;
    if (!key) throw notFound();
    let object: PhotoModelObject;
    try {
      object = await this.storage.getPhotoModelObject(key, { runId: run.id, n: version.n });
    } catch (error) {
      if (error instanceof ReviewObjectError && ['REVIEW_STORAGE_UNAVAILABLE', 'REVIEW_OBJECT_TIMEOUT', 'REVIEW_OBJECT_UNREADABLE'].includes(error.code)) {
        // The purge may have taken the object: a run that ended meanwhile answers 404, not 503.
        if ((await this.runs.liveRunForVendor(input.vendorId, input.productId))?.id !== run.id) throw notFound();
        throw new ServiceUnavailableException({ code: 'PHOTO_MODEL_FILE_UNAVAILABLE', message: 'The file cannot be read right now.' });
      }
      // An object storage says is not there (REVIEW_OBJECT_MISSING), bytes that are not what the key names, a key that is not
      // the version's: there is no such file to give, on a live run too. 404, never 503.
      throw notFound();
    }
    if ((await this.runs.liveRunForVendor(input.vendorId, input.productId))?.id !== run.id) throw notFound();
    return object;
  }
}
