import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { type CapturePhotoSlot, missingPhotoSlots } from '@keyif/scene-schema';
import { randomUUID } from 'node:crypto';
import { lockObjectProduct } from '../assets/object-promotion';
import { AppConfigService } from '../config/app-config.service';
import { photoModelListAllows } from '../config/env.schema';
import { Prisma } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { EVIDENCE_MAX_FRAMES, EvidenceStorage } from '../storage/evidence-storage.service';
import { CONSENT_POLICY, CONSENT_TEXTS, consentLockKey, type ConsentPolicy, type ConsentTexts, isObjectCapturePurposeReleased } from '../users/consent';
import { CaptureEvidenceService, EVIDENCE_UNAVAILABLE, type FrameRecord } from './capture-evidence.service';
import { type ProcessedFrame, processFrame, PRODUCT_PHOTO_MAX_BYTES, PRODUCT_PHOTO_MAX_EDGE } from './evidence-frames';
import { frontPhotoIndex, parsePhotoSlots, storedPhotoSlots } from './evidence-purpose';
import { LIVE_EVIDENCE } from './evidence-sql';
import { frameHttpError } from './frame-errors';
import { PHOTO_SET_RUN_SEAM, type PhotoSetRunSeam } from './photo-set-run.seam';

/** Spec D2: a set is created with 3 to 12 photos and grows to at most 12. */
export const PHOTO_SET_MIN_PHOTOS = 3;
export const PHOTO_SET_MAX_PHOTOS = EVIDENCE_MAX_FRAMES;
/** As the evidence upload's lease (literal in the SQL below): the sweep leaves the row alone while its objects are written. */
const WRITE_LEASE_SECONDS = 600;
const WRITE_BUDGET_MS = 300_000;

export const PHOTO_MODEL_UNAVAILABLE = { code: 'PHOTO_MODEL_UNAVAILABLE', message: 'Building a model from photos is not available now.' } as const;
/** The switch is on, but the routes are open only for the vendors named in `PHOTO_MODEL_VENDOR_IDS` (the photo-set routes and the photo-model routes alike). */
export const PHOTO_MODEL_NOT_OPEN = { code: 'PHOTO_MODEL_NOT_OPEN', message: 'Building a model from photos is not open for this vendor yet.' } as const;
/** The switch is on, but the consent text that covers product photos (OBJECT_CAPTURE version 2) cannot be granted here yet. */
export const PHOTO_MODEL_CONSENT_TEXT_UNRELEASED = { code: 'PHOTO_MODEL_CONSENT_TEXT_UNRELEASED', message: 'Building a model from photos is not available yet.' } as const;

export interface PhotoSetPhoto {
  /** The photo's number in the set, from 0. It never changes. */
  index: number;
  slot: CapturePhotoSlot | null;
  width: number;
  height: number;
}

/** What a vendor is told about a set. No key, no link, no hash, no bytes. */
export interface PhotoSetView {
  id: string;
  createdAt: string;
  expiresAt: string;
  photos: PhotoSetPhoto[];
  /**
   * The number of the set's front photo: the first photo whose slot is FRONT (`frontPhotoIndex`). A set may hold several
   * photos of one view; this is the one a build takes as "the front photo", and it does not change when photos are added.
   */
  frontIndex: number | null;
  /** The required views no photo of the set shows; each inner list is satisfied by any one of its slots. */
  missing: CapturePhotoSlot[][];
  maxPhotos: number;
}

/** A live set as a build reads it (part 7): its frames are read with `CaptureEvidenceService.readFrames(id)`. */
export interface ProductPhotoSet {
  id: string;
  uploadedById: string | null;
  consentVersion: number;
  frameCount: number;
  frames: FrameRecord[];
  slots: (CapturePhotoSlot | null)[];
  /** The front photo's number: the first FRONT by number (`frontPhotoIndex`); repeats of a slot are allowed, the choice is fixed. */
  frontIndex: number | null;
  /** sha256 of every frame, in order: what a version records as "built from" (`startsWithFrames`). */
  frameShas: string[];
  createdAt: Date;
  expiresAt: Date;
  /** An append is writing its objects right now. */
  leased: boolean;
}

export interface PhotoSetRequest {
  vendorId: string;
  productId: string;
  userId: string;
  photos: Buffer[];
  /** The raw `slots` form field. */
  slots: unknown;
}

const notFound = () => new NotFoundException({ code: 'NOT_FOUND', message: 'Not found.' });
const unavailable = () => new ServiceUnavailableException(EVIDENCE_UNAVAILABLE);
const expired = () => new ConflictException({ code: 'EVIDENCE_EXPIRED', message: 'The photos were withdrawn or the model approved while they were uploaded; they are not kept.' });

/**
 * OC-10a part 2a (spec D2, D3): the product photo set, evidence without a scan (`purpose = PRODUCT_PHOTOS`, no asset). It lives
 * in the same table, bucket and sweep as scan evidence and is expired by the same paths (withdrawal by the vendor, a withdrawn
 * consent, an admin, 30 days) plus the approval of a photo model (`CaptureEvidenceService.expireForApprovedAsset`).
 *
 * One live set per product. It only grows: `append` writes behind the last frame, so a photo keeps its number for the set's
 * life, and `frames[n].sha256` is the record a build is checked against. Replacing it is a new set and has to be asked for
 * (`replace`); the old set ends, and its run is cancelled, only in the transaction that completes the new one, so a storage
 * failure leaves the product with the set it had. What a run has to say is the seam's (`PhotoSetRunSeam`).
 *
 * Consent (review B2): the caller's own OBJECT_CAPTURE grant of at least version 2. Until that text can be granted in this
 * environment (it does not exist yet; in production it must also be released) every write answers 503 and nothing is stored.
 *
 * Like the evidence service, nothing here returns, logs or audits an object key, a link or image bytes.
 */
@Injectable()
export class ProductPhotoSetService {
  private readonly log = new Logger(ProductPhotoSetService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: EvidenceStorage,
    private readonly evidence: CaptureEvidenceService,
    private readonly config: AppConfigService,
    @Inject(CONSENT_POLICY) private readonly policy: ConsentPolicy,
    @Inject(CONSENT_TEXTS) private readonly texts: ConsentTexts,
    @Inject(PHOTO_SET_RUN_SEAM) private readonly runs: PhotoSetRunSeam,
  ) {}

  /**
   * 503 before anything is read: while `PHOTO_MODEL_ENABLED` is false (every route), and for a write also while the consent text
   * product photos need is not grantable here. The second is a lock of its own, not a consequence of the switch (spec D3).
   *
   * Between the two, for the vendor of the request: 403 PHOTO_MODEL_NOT_OPEN unless the vendor is named in
   * `PHOTO_MODEL_VENDOR_IDS` (review of part 7, M1). The photo set exists only to build a model from; a vendor the model
   * routes are closed for must not be asked for the consent or upload photos that can never be built from. Every route passes
   * its vendor; `vendorId` is left out only by `view`, whose caller has checked it.
   */
  assertAvailable(kind: 'read' | 'write', vendorId?: string): void {
    if (!this.config.photoModel.enabled) throw new ServiceUnavailableException(PHOTO_MODEL_UNAVAILABLE);
    if (vendorId !== undefined && !photoModelListAllows(this.config.photoModel.allowedVendorIds, vendorId)) {
      throw new ForbiddenException(PHOTO_MODEL_NOT_OPEN);
    }
    if (kind === 'write' && !isObjectCapturePurposeReleased(this.texts, this.policy, 'PRODUCT_PHOTOS', this.config.isProduction)) {
      throw new ServiceUnavailableException(PHOTO_MODEL_CONSENT_TEXT_UNRELEASED);
    }
  }

  /** The product's live set, or null. The caller has checked that the product is the vendor's. */
  async view(productId: string): Promise<PhotoSetView | null> {
    this.assertAvailable('read');
    const set = await this.liveSetOfProduct(productId);
    return set ? toView(set) : null;
  }

  /**
   * For a build (part 7): the product's live set with its frame hashes, or null. Not gated by the switch: the runner has its own
   * gate. Expiry is also read against `clock_timestamp()`: `now()` is the transaction's start, and under `lock` this statement
   * may have waited for a transaction that ended the set after that.
   */
  liveSetOfProduct(productId: string, db: Pick<Prisma.TransactionClient, '$queryRaw'> = this.prisma, lock = false): Promise<ProductPhotoSet | null> {
    return db.$queryRaw<SetRow[]>`
      SELECT e.id, e.uploaded_by_id, e.frame_count, e.frames, e.slots, e.consent_version, e.created_at, e.expires_at,
             (e.purge_lease_until IS NOT NULL AND e.purge_lease_until > clock_timestamp()) AS leased
      FROM capture_evidence e LEFT JOIN products p ON p.id = e.product_id
      WHERE e.product_id = ${productId} AND e.purpose = 'PRODUCT_PHOTOS' AND ${LIVE_EVIDENCE} AND e.expires_at > clock_timestamp()
      ORDER BY e.created_at DESC, e.id LIMIT 1 ${lock ? Prisma.sql`FOR UPDATE OF e` : Prisma.empty}`.then(([row]) => (row ? toSet(row) : null));
  }

  /**
   * Creates the product's set from 3 to 12 photos, each with a slot, the required views all present. Order of writes, so that
   * no object exists without a row and a product never loses the set it has to a failed upload (review M1):
   *  0. every photo is processed;
   *  1. one transaction (product lock, consent lock) checks, asks the seam whether the present set may be replaced, ends
   *     uploads of this product that never finished, and writes the new row: slots, no frames, a write lease, and an expiry one
   *     millisecond short of its full term, which keeps it out of the unique index while the present set is still there;
   *  2. the objects;
   *  3. one transaction (product lock, consent lock) tells the seam (part 7 cancels the run), ends the present set, and gives
   *     the new one its frames and its full term.
   * A failure in 2 or 3 expires only the new row (the sweep removes what was written); the present set and its run stay.
   *
   * A product that already has a set answers 409 PHOTO_SET_EXISTS unless `replace` is set.
   */
  async create(input: PhotoSetRequest & { replace: boolean }): Promise<PhotoSetView> {
    this.assertAvailable('write', input.vendorId);
    const slots = this.slotsOf(input, PHOTO_SET_MIN_PHOTOS);
    const missing = missingPhotoSlots(slots);
    if (missing.length > 0) {
      throw new BadRequestException({ code: 'PHOTO_SLOTS_MISSING', message: 'The photo set needs a front, a diagonal and a side view.', details: { missing } });
    }
    if (!this.storage.enabled) throw unavailable();
    // Cheap checks before any decode; the locked re-check below stays authoritative.
    await this.preCheck(input);
    if (!input.replace && (await this.currentSets(this.prisma, input.productId)).length > 0) throw exists();

    const processed = await this.process(input.photos, []);
    const row = await this.prisma.$transaction((tx) => this.insertUnderLocks(tx, input, slots));

    try {
      const started = Date.now();
      for (const [frame, data] of processed.entries()) {
        if (Date.now() - started > WRITE_BUDGET_MS) throw new Error('photo set write budget exceeded');
        await this.storage.putEvidence(row.id, frame, data.data);
      }
      await this.prisma.$transaction((tx) => this.completeUnderLocks(tx, input, row.id, processed));
    } catch (error) {
      await this.expireAfterFailedWrite(row.id);
      // A refusal (the new set ended meanwhile, the seam said no) is the answer; anything else is storage or the database.
      throw error instanceof HttpException ? error : unavailable();
    }
    return this.committed(input.productId, row.id);
  }

  /**
   * Adds 1 or more photos behind the last one, up to 12 in the set. The frames already there are not read, moved or rewritten.
   * Only the person who created the set may add to it: the set expires with that person's consent, and a photo of someone else
   * inside it would not follow its own uploader's withdrawal.
   *
   * Order of writes: process; one transaction (product lock, consent lock, the set's row) checks, asks the seam whether the run
   * takes photos now, and takes the write lease, so that two appends never write the same numbers and the sweep cannot purge
   * the set under the objects; the objects, at the numbers behind `frame_count` (no reader looks there yet); then one
   * transaction (product lock) adds frames, slots and the count in one statement, releases the lease, and lets the seam enrol
   * the round. A failure before that statement commits releases the lease and leaves the set, and the run, exactly as they
   * were; the stray objects are overwritten by the next append or deleted with the set (the sweep deletes all twelve keys).
   */
  async append(input: PhotoSetRequest): Promise<PhotoSetView> {
    this.assertAvailable('write', input.vendorId);
    const slots = this.slotsOf(input, 1);
    if (!this.storage.enabled) throw unavailable();
    await this.preCheck(input);
    const before = await this.liveSetOfProduct(input.productId);
    assertAppendable(before, input.userId, slots.length);
    // OC-25 (F1): a run that takes no added photos says so before anything is said about the photos (409 PHOTO_DUPLICATE).
    await this.runs.refusesPhotos(this.prisma, { productId: input.productId, evidenceId: before.id });

    const processed = await this.process(input.photos, before.frameShas);
    const set = await this.prisma.$transaction((tx) => this.leaseUnderLocks(tx, input, processed));

    let live: boolean;
    try {
      const started = Date.now();
      for (const [offset, data] of processed.entries()) {
        if (Date.now() - started > WRITE_BUDGET_MS) throw new Error('photo set write budget exceeded');
        await this.storage.putEvidence(set.id, set.frameCount + offset, data.data);
      }
      live = await this.prisma.$transaction((tx) => this.appendUnderLock(tx, input.productId, set, processed, slots, input.userId));
    } catch (error) {
      await this.releaseAfterFailedAppend(set.id, set.frameCount);
      throw error instanceof HttpException ? error : unavailable();
    }
    if (!live) throw expired();
    return this.committed(input.productId, set.id);
  }

  /** 400 FRAMES_COUNT unless `min`..12 photos; 400 PHOTO_SLOTS_INVALID unless `slots` names one slot of the shared list per photo. */
  private slotsOf(input: PhotoSetRequest, min: number): CapturePhotoSlot[] {
    if (input.photos.length < min || input.photos.length > PHOTO_SET_MAX_PHOTOS) {
      throw new BadRequestException({ code: 'FRAMES_COUNT', message: `Attach ${min}–${PHOTO_SET_MAX_PHOTOS} photos in the "photos" field.` });
    }
    const slots = parsePhotoSlots(input.slots, input.photos.length);
    if (!slots) {
      throw new BadRequestException({ code: 'PHOTO_SLOTS_INVALID', field: 'slots', message: 'Name the view of every photo in "slots", comma-separated, in the order of the photos.' });
    }
    return slots;
  }

  /**
   * Every photo through `processFrame` at 2048 px and at most 2 MB stored, one at a time. A photo whose stored bytes equal an earlier one of the request
   * or one already in the set is refused (409 PHOTO_DUPLICATE): a repeated request must not add the same photos twice.
   */
  private async process(photos: Buffer[], known: readonly string[]): Promise<ProcessedFrame[]> {
    const seen = new Set(known);
    const processed: ProcessedFrame[] = [];
    for (const [index, photo] of photos.entries()) {
      let frame: ProcessedFrame;
      try {
        frame = await processFrame(photo, undefined, { maxEdge: PRODUCT_PHOTO_MAX_EDGE, maxBytes: PRODUCT_PHOTO_MAX_BYTES });
      } catch (error) {
        throw frameHttpError(error, index);
      }
      if (seen.has(frame.sha256)) {
        throw new ConflictException({ code: 'PHOTO_DUPLICATE', message: 'This photo is already in the set.', details: { frame: index } });
      }
      seen.add(frame.sha256);
      processed.push(frame);
    }
    return processed;
  }

  /** Unlocked: the product is the vendor's, live and an OBJECT; the caller's consent covers product photos. */
  private async preCheck(input: PhotoSetRequest): Promise<void> {
    const [product] = await this.prisma.$queryRaw<{ vendor_id: string; deleted_at: Date | null; kind: string }[]>`
      SELECT vendor_id, deleted_at, kind FROM products WHERE id = ${input.productId}`;
    if (!product || product.kind !== 'OBJECT' || product.vendor_id !== input.vendorId || product.deleted_at !== null) throw notFound();
    await this.evidence.assertObjectCaptureConsent(input.userId, 'PRODUCT_PHOTOS');
  }

  /**
   * The start of both transactions, in the evidence upload's order: the product lock; the product still the vendor's; the
   * caller still a member of an approved vendor; the caller's consent lock (before the first capture_evidence statement, so
   * the transaction never holds an evidence row while it waits for it); the consent. Returns the version the set records.
   */
  private async lockAndCheck(tx: Prisma.TransactionClient, input: PhotoSetRequest): Promise<number> {
    if (!(await lockObjectProduct(tx, input.productId))) throw notFound();
    const [product] = await tx.$queryRaw<{ vendor_id: string; deleted_at: Date | null }[]>`
      SELECT vendor_id, deleted_at FROM products WHERE id = ${input.productId}`;
    if (!product || product.vendor_id !== input.vendorId || product.deleted_at !== null) throw notFound();
    const [standing] = await tx.$queryRaw<{ status: string; member: boolean }[]>`
      SELECT v.status::text AS status,
             EXISTS (SELECT 1 FROM vendor_members m WHERE m.vendor_id = v.id AND m.user_id = ${input.userId}) AS member
      FROM vendor_profiles v WHERE v.id = ${input.vendorId}`;
    if (!standing?.member) throw new ForbiddenException({ code: 'VENDOR_MEMBERSHIP_ENDED', message: 'You are no longer a member of this vendor team.' });
    if (standing.status !== 'APPROVED') throw new ForbiddenException({ code: 'VENDOR_NOT_APPROVED', status: standing.status, message: 'Your vendor application has not been approved yet.' });
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${consentLockKey(input.userId)}, 0))`;
    return this.evidence.objectCaptureConsentVersion(tx, input.userId, 'PRODUCT_PHOTOS');
  }

  /**
   * What stands in the way of a create: the product's unexpired sets that are complete (the live set; at most one) or still
   * being written (another create in flight). An upload that died (incomplete, its lease lapsed) is not one; the create ends
   * it without asking. `clock_timestamp()`: see `liveSetOfProduct`.
   */
  private currentSets(db: Pick<Prisma.TransactionClient, '$queryRaw'>, productId: string, lock = false): Promise<{ id: string; complete: boolean }[]> {
    return db.$queryRaw<{ id: string; complete: boolean }[]>`
      SELECT id, jsonb_array_length(frames) = frame_count AS complete FROM capture_evidence
      WHERE product_id = ${productId} AND purpose = 'PRODUCT_PHOTOS' AND purged_at IS NULL AND expires_at > clock_timestamp()
        AND (jsonb_array_length(frames) = frame_count OR purge_lease_until > clock_timestamp())
      ORDER BY created_at DESC, id ${lock ? Prisma.sql`FOR UPDATE` : Prisma.empty}`;
  }

  /** Step 1 of `create`. Nothing here ends the present set. */
  private async insertUnderLocks(tx: Prisma.TransactionClient, input: PhotoSetRequest & { replace: boolean }, slots: CapturePhotoSlot[]): Promise<{ id: string }> {
    const consentVersion = await this.lockAndCheck(tx, input);
    const current = await this.currentSets(tx, input.productId, true);
    if (current.length > 0 && !input.replace) throw exists();
    // SEAM (part 7): may the set a run uses be replaced now? Asked before any photo is stored; the run is cancelled in step 3.
    for (const set of current.filter((row) => row.complete)) await this.runs.mayReplace(tx, { productId: input.productId, evidenceId: set.id });
    // Uploads that never finished (dead, or another create in flight, which then answers 409 EVIDENCE_EXPIRED) end here.
    await tx.$executeRaw`
      UPDATE capture_evidence SET expires_at = LEAST(expires_at, date_trunc('milliseconds', now()))
      WHERE product_id = ${input.productId} AND purpose = 'PRODUCT_PHOTOS' AND purged_at IS NULL AND expires_at > now()
        AND jsonb_array_length(frames) <> frame_count`;
    const id = randomUUID();
    // createdAt from the database clock, to the millisecond the column keeps. expiresAt one millisecond short of the 30 days:
    // the unique index covers sets at full term, and the present set keeps that place until step 3 raises this one to it.
    const [row] = await tx.$queryRaw<{ id: string }[]>`
      INSERT INTO capture_evidence (id, vendor_id, product_id, asset_id, uploaded_by_id, purpose, frame_count, frames, slots, consent_version, created_at, expires_at, purge_lease_until)
      VALUES (${id}, ${input.vendorId}, ${input.productId}, NULL, ${input.userId}, 'PRODUCT_PHOTOS'::"CaptureEvidencePurpose", ${slots.length}, '[]'::jsonb, ${JSON.stringify(slots)}::jsonb, ${consentVersion},
              date_trunc('milliseconds', LOCALTIMESTAMP), date_trunc('milliseconds', LOCALTIMESTAMP) + interval '30 days' - interval '1 millisecond', now() + interval '600 seconds')
      RETURNING id`;
    return { id: row!.id };
  }

  /**
   * Step 3 of `create`, after the objects are written: under the product lock and the uploader's consent lock (taken before
   * the first capture_evidence statement, as everywhere), the new row must still be unexpired (a withdrawal, a withdrawn
   * consent or a later create ends it: 409 EVIDENCE_EXPIRED); then the seam, the end of every other set of the product, and
   * the new set's frames and full term, together or not at all.
   */
  private async completeUnderLocks(tx: Prisma.TransactionClient, input: PhotoSetRequest, id: string, processed: ProcessedFrame[]): Promise<void> {
    if (!(await lockObjectProduct(tx, input.productId))) throw expired();
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${consentLockKey(input.userId)}, 0))`;
    const [mine] = await tx.$queryRaw<{ id: string }[]>`
      SELECT id FROM capture_evidence WHERE id = ${id} AND purged_at IS NULL AND expires_at > clock_timestamp() FOR UPDATE`;
    if (!mine) throw expired();
    const replaced = await tx.$queryRaw<{ id: string }[]>`
      SELECT e.id FROM capture_evidence e LEFT JOIN products p ON p.id = e.product_id
      WHERE e.product_id = ${input.productId} AND e.purpose = 'PRODUCT_PHOTOS' AND e.id <> ${id} AND ${LIVE_EVIDENCE} AND e.expires_at > clock_timestamp()
      ORDER BY e.created_at, e.id FOR UPDATE OF e`;
    // SEAM (part 7): the run that uses the set is cancelled here, in the transaction that ends the set; a 409 keeps both.
    for (const set of replaced) await this.runs.beforeReplace(tx, { productId: input.productId, evidenceId: set.id, replacedById: id });
    // One live set per product: every other one goes, below its full term (also one whose 30 days lapsed but which the sweep
    // has not purged yet: it still holds the unique index's place).
    await tx.$executeRaw`
      UPDATE capture_evidence SET expires_at = LEAST(expires_at - interval '1 millisecond', date_trunc('milliseconds', now()))
      WHERE product_id = ${input.productId} AND purpose = 'PRODUCT_PHOTOS' AND id <> ${id} AND purged_at IS NULL
        AND (expires_at > now() OR expires_at = created_at + interval '30 days')`;
    const stored = await tx.$queryRaw<{ id: string }[]>`
      UPDATE capture_evidence
      SET frames = ${JSON.stringify(processed.map(toRecord))}::jsonb, purge_lease_until = NULL, expires_at = created_at + interval '30 days'
      WHERE id = ${id} AND purged_at IS NULL
      RETURNING id`;
    if (stored.length === 0) throw expired();
  }

  /** The first transaction of `append`. */
  private async leaseUnderLocks(tx: Prisma.TransactionClient, input: PhotoSetRequest, processed: ProcessedFrame[]): Promise<ProductPhotoSet> {
    await this.lockAndCheck(tx, input);
    const set = await this.liveSetOfProduct(input.productId, tx, true);
    assertAppendable(set, input.userId, processed.length);
    await this.runs.refusesPhotos(tx, { productId: input.productId, evidenceId: set.id });
    const known = new Set(set.frameShas);
    const repeated = processed.findIndex((frame) => known.has(frame.sha256));
    if (repeated >= 0) throw new ConflictException({ code: 'PHOTO_DUPLICATE', message: 'This photo is already in the set.', details: { frame: repeated } });
    // SEAM (part 9): the run refuses while it works or at its caps. Nothing is enrolled yet.
    await this.runs.mayAppend(tx, { productId: input.productId, evidenceId: set.id, frameCount: set.frameCount, added: processed.length });
    await tx.$executeRaw`UPDATE capture_evidence SET purge_lease_until = now() + interval '600 seconds' WHERE id = ${set.id}`;
    return set;
  }

  /**
   * The last transaction of `append`, under the product lock: the frames, slots and count in one statement, and — only when
   * that made them part of a live set — the seam's enrolment of the round, together or not at all. False: the set ended while
   * the photos were written (they were added to a set the sweep takes; no round).
   */
  private async appendUnderLock(
    tx: Prisma.TransactionClient, productId: string, set: ProductPhotoSet, processed: ProcessedFrame[], slots: CapturePhotoSlot[], addedById: string,
  ): Promise<boolean> {
    if (!(await lockObjectProduct(tx, productId))) throw expired();
    const [stored] = await tx.$queryRaw<{ live: boolean }[]>`
      UPDATE capture_evidence
      SET frames = frames || ${JSON.stringify(processed.map(toRecord))}::jsonb, slots = slots || ${JSON.stringify(slots)}::jsonb,
          frame_count = frame_count + ${processed.length}, purge_lease_until = NULL
      WHERE id = ${set.id} AND purged_at IS NULL AND frame_count = ${set.frameCount} AND jsonb_array_length(frames) = ${set.frameCount}
      RETURNING expires_at > clock_timestamp() AS live`;
    if (!stored) throw new Error('photo set row changed');
    // Part 9: the PHOTOS_ADDED round, in the transaction that added the photos; a refusal rolls the photos back with it.
    if (stored.live) await this.runs.onAppended(tx, { productId, evidenceId: set.id, frameCount: set.frameCount + processed.length, added: processed.length, addedById });
    return stored.live;
  }

  /** The set as stored after a write. Gone (withdrawn, replaced or approved in that instant): the photos are not kept. */
  private async committed(productId: string, id: string): Promise<PhotoSetView> {
    const set = await this.liveSetOfProduct(productId);
    if (!set || set.id !== id) throw expired();
    return toView(set);
  }

  /** Best effort: if even this fails the row's lease lapses and, being incomplete, the sweep takes it. */
  private async expireAfterFailedWrite(id: string): Promise<void> {
    try {
      await this.prisma.$executeRaw`
        UPDATE capture_evidence SET expires_at = LEAST(expires_at, date_trunc('milliseconds', now())), purge_lease_until = NULL WHERE id = ${id} AND jsonb_array_length(frames) <> frame_count`;
    } catch {
      this.log.error('Product photo set: a failed upload could not be expired; the sweep takes it when its write lease lapses.');
    }
  }

  /** Best effort: if this fails the lease lapses by itself (`WRITE_LEASE_SECONDS`) and the set can be appended to again. */
  private async releaseAfterFailedAppend(id: string, frameCount: number): Promise<void> {
    try {
      await this.prisma.$executeRaw`
        UPDATE capture_evidence SET purge_lease_until = NULL WHERE id = ${id} AND frame_count = ${frameCount} AND purged_at IS NULL`;
    } catch {
      this.log.error(`Product photo set: a failed append could not release its lease; it lapses after ${WRITE_LEASE_SECONDS} seconds.`);
    }
  }
}

const exists = () => new ConflictException({ code: 'PHOTO_SET_EXISTS', message: 'This product already has a photo set. Add photos to it, or replace it.' });

/** The append rules, shared by the unlocked check and the locked re-check. */
function assertAppendable(set: ProductPhotoSet | null, userId: string, added: number): asserts set is ProductPhotoSet {
  if (!set) throw new NotFoundException({ code: 'PHOTO_SET_NOT_FOUND', message: 'This product has no photo set.' });
  if (set.uploadedById !== userId) {
    throw new ForbiddenException({ code: 'PHOTO_SET_NOT_UPLOADER', message: 'Only the person who uploaded this photo set can add photos to it.' });
  }
  if (set.leased) throw new ConflictException({ code: 'PHOTO_SET_BUSY', message: 'Photos are being added to this set right now; try again in a moment.' });
  if (set.frameCount + added > PHOTO_SET_MAX_PHOTOS) {
    throw new ConflictException({ code: 'PHOTO_SET_FULL', message: `A photo set holds at most ${PHOTO_SET_MAX_PHOTOS} photos.`, details: { limit: PHOTO_SET_MAX_PHOTOS, photos: set.frameCount } });
  }
}

interface SetRow {
  id: string;
  uploaded_by_id: string | null;
  frame_count: number;
  frames: unknown;
  slots: unknown;
  consent_version: number;
  created_at: Date;
  expires_at: Date;
  leased: boolean;
}

const toRecord = ({ width, height, bytes, sha256 }: ProcessedFrame): FrameRecord => ({ width, height, bytes, sha256 });

function toSet(row: SetRow): ProductPhotoSet {
  const frames = (Array.isArray(row.frames) ? (row.frames as FrameRecord[]) : []).map(({ width, height, bytes, sha256 }) => ({ width, height, bytes, sha256 }));
  const slots = storedPhotoSlots(row.slots, frames.length);
  return {
    id: row.id,
    uploadedById: row.uploaded_by_id,
    consentVersion: row.consent_version,
    frameCount: row.frame_count,
    frames,
    slots,
    frontIndex: frontPhotoIndex(slots),
    frameShas: frames.map((frame) => frame.sha256),
    createdAt: row.created_at,
    expiresAt: row.expires_at,
    leased: row.leased,
  };
}

function toView(set: ProductPhotoSet): PhotoSetView {
  return {
    id: set.id,
    createdAt: set.createdAt.toISOString(),
    expiresAt: set.expiresAt.toISOString(),
    photos: set.frames.map((frame, index) => ({ index, slot: set.slots[index] ?? null, width: frame.width, height: frame.height })),
    frontIndex: set.frontIndex,
    missing: missingPhotoSlots(set.slots),
    maxPhotos: PHOTO_SET_MAX_PHOTOS,
  };
}
