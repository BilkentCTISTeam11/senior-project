import {
  ConflictException, ForbiddenException, HttpException, Inject, Injectable, NotFoundException, ServiceUnavailableException,
} from '@nestjs/common';
import { missingPhotoSlots } from '@keyif/scene-schema';
import { CaptureEvidenceService } from '../capture-evidence/capture-evidence.service';
import { PHOTO_MODEL_CONSENT_TEXT_UNRELEASED, PHOTO_MODEL_NOT_OPEN, PHOTO_MODEL_UNAVAILABLE, ProductPhotoSetService } from '../capture-evidence/product-photo-set.service';
import { AppConfigService } from '../config/app-config.service';
import { PrismaService } from '../prisma/prisma.service';
import { type PhotoModelObject, ReviewObjectError, StorageService } from '../storage/storage.service';
import { CONSENT_POLICY, CONSENT_TEXTS, type ConsentPolicy, type ConsentTexts, isObjectCapturePurposeReleased, objectCaptureRequiredVersion } from '../users/consent';
import { PHOTO_MODEL_LEASE_TTL_MS } from './call-limits';
import { PhotoModelRoundStore } from './round-store';
import { roundsLeft, type PhotoModelCaps } from './run-state';
import { PhotoModelRunStore, type EnrolRunOutcome } from './run-store';
import { photoModelGate, PHOTO_MODEL_PROMPT_VERSION, type PhotoModelGate } from './runner-rules';
import { isGlbKeyOf, parseRenders, type PhotoModelView } from './storage-keys';
import { vendorRunOf, type VendorPhotoModelView } from './vendor-projection';

/** In-memory pauses of this process, as the judge keeps its own (spec D1): set by the runner, read by the runner and the start route. */
@Injectable()
export class PhotoModelPause {
  private claims = 0;
  private starts = 0;
  /** No claim before this time (epoch ms): a configuration fault of the provider. */
  get claimsPausedUntil(): number { return this.claims; }
  /** No new run before this time (epoch ms): Blender is unavailable, or a configuration fault. */
  get startsPausedUntil(): number { return this.starts; }
  pauseStarts(ms: number): void { this.starts = Math.max(this.starts, Date.now() + ms); }
  pauseClaims(ms: number): void {
    this.claims = Math.max(this.claims, Date.now() + ms);
    this.pauseStarts(ms);
  }
}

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

/** PostgreSQL ended this transaction to break a lock cycle (SQLSTATE 40P01); see the database review of part 2b. */
function isDeadlock(error: unknown): boolean {
  const e = error as { code?: unknown; meta?: { code?: unknown }; message?: unknown } | null;
  return e?.code === '40P01' || e?.meta?.code === '40P01' || (typeof e?.message === 'string' && /40P01|deadlock detected/.test(e.message));
}
/** A vendor's write route tries once more on a deadlock rather than answer 500 (account deletion can cross it). */
async function retryOnDeadlock<T>(work: () => Promise<T>): Promise<T> {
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
  ) {}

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

  /** D11: the product's caps over all of its runs. */
  get caps(): PhotoModelCaps {
    return { maxRounds: this.config.photoModel.maxRounds, productBudgetMicroUsd: this.config.photoModel.productBudgetMicroUsd };
  }

  /** The OBJECT_CAPTURE version a photo set's uploader must hold for the set to be built from (2). */
  get requiredConsentVersion(): number {
    return objectCaptureRequiredVersion(this.policy, 'PRODUCT_PHOTOS');
  }

  isVendorAllowed(vendorId: string): boolean {
    return this.config.photoModel.allowedVendorIds.includes(vendorId.toLowerCase());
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
   *  5. the product's newest root scan, whatever its status, is the run's measurement (D4);
   *  6. the enrolment, which holds the product lock: the day's caps (3 runs per product, 10 per vendor), the product's
   *     spend cap, one live run per product (409 PHOTO_MODEL_DAY_LIMIT, PHOTO_MODEL_PRODUCT_LIMIT, PHOTO_MODEL_RUN_EXISTS);
   *     and, in the same transaction, no start while a call of the product's previous run may still be in flight (409
   *     PHOTO_MODEL_PREVIOUS_RUN_ENDING with `retryAt`: such a call is not in the ledger yet, so the caps would not see it).
   */
  async start(input: { vendorId: string; productId: string; userId: string }): Promise<VendorPhotoModelView> {
    this.assertOpen(input.vendorId, 'start');
    if (Date.now() < this.pause.startsPausedUntil) {
      throw new ServiceUnavailableException({ code: 'PHOTO_MODEL_PAUSED', message: 'Building a model from photos is paused for a while; try again later.' });
    }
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
    const [scan] = await this.prisma.$queryRaw<{ id: string }[]>`
      SELECT id FROM assets_3d WHERE product_id = ${product.id} AND tier = 'TIER3_VENDOR_SCAN' AND repair_source_asset_id IS NULL
      ORDER BY version DESC, id DESC LIMIT 1`;

    // Review of part 7 (minor 1): a live run of the product whose files are already due (its set ended) is ended HERE, in a
    // statement that commits. `enrol` would end it inside the transaction below, and a refusal after that (a call of that run
    // may still be in flight) would roll the end back: the run would be live and due again, every later start would end it
    // afresh and be refused afresh. Ended first, its end stays and the wait is counted from one moment.
    await retryOnDeadlock(() => this.runs.endDueRunsOfProduct(product.id));

    let outcome: EnrolRunOutcome;
    try {
      outcome = await retryOnDeadlock(() => this.prisma.$transaction(async (tx) => {
        const enrolled = await this.runs.enrol({
          productId: product.id, vendorId: input.vendorId, evidenceId: set.id, startedById: input.userId, scanAssetId: scan?.id ?? null,
          promptVersion: PHOTO_MODEL_PROMPT_VERSION, caps: this.caps,
        }, tx);
        if (enrolled.kind !== 'INSERTED') return enrolled;
        const freeAt = await this.runs.callMayBeInFlightUntil(product.id, Math.ceil(PHOTO_MODEL_LEASE_TTL_MS / 1000), tx);
        if (freeAt) throw new StartRefused(freeAt);
        return enrolled;
      }));
    } catch (error) {
      if (!(error instanceof StartRefused)) throw error;
      throw conflict('PHOTO_MODEL_PREVIOUS_RUN_ENDING', 'The previous run of this product is still ending; try again in a few minutes.', { retryAt: error.freeAt.toISOString() });
    }
    switch (outcome.kind) {
      case 'INSERTED': return this.view(input.vendorId, product.id);
      case 'DAY_CAPPED': throw conflict('PHOTO_MODEL_DAY_LIMIT', 'Today\'s number of new model runs is used up; try again tomorrow.');
      case 'PRODUCT_CAPPED': throw conflict('PHOTO_MODEL_PRODUCT_LIMIT', 'This product has used what it may; accept a version or ask the team.');
      case 'CONFLICT': throw conflict('PHOTO_MODEL_RUN_EXISTS', 'This product already has a model run.');
      case 'NO_SET': throw conflict('PHOTO_SET_REQUIRED', 'Upload the product\'s photos first.');
      case 'SCAN_INVALID': throw conflict('PHOTO_MODEL_RUN_EXISTS', 'The product changed while the run was started; try again.');
      case 'NO_PRODUCT': throw notFound();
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
    if (!cancelled) throw conflict('PHOTO_MODEL_NO_RUN', 'This product has no model run to cancel.');
    return this.view(input.vendorId, input.productId);
  }

  /** `GET photo-model`: the product's newest run as its vendor sees it (`vendor-projection.ts`), or `run: null`. */
  async view(vendorId: string, productId: string): Promise<VendorPhotoModelView> {
    this.assertOpen(vendorId, 'read');
    const run = (await this.runs.liveRunForVendor(vendorId, productId)) ?? (await this.runs.latestRunForVendor(vendorId, productId));
    const left = roundsLeft(await this.runs.productUsage(productId), this.caps);
    if (!run) return { run: null, roundsLeft: left, canStart: true };
    const [versions, questions] = await Promise.all([this.runs.versionsForVendor(vendorId, run.id), this.rounds.questionsForVendor(vendorId, run.id, 'OPEN')]);
    const view = vendorRunOf(productId, run, versions, questions);
    return { run: view, roundsLeft: left, canStart: !view.canCancel };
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
