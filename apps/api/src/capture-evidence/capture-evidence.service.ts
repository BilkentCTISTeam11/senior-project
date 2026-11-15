import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { createHash, randomUUID } from 'node:crypto';
import { lockObjectProduct } from '../assets/object-promotion';
import { AuditService } from '../audit/audit.service';
import { ConsentType, type Prisma } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { EVIDENCE_MAX_FRAMES, EvidenceStorage } from '../storage/evidence-storage.service';
import { AppConfigService } from '../config/app-config.service';
import {
  CONSENT_POLICY, CONSENT_TEXTS, OBJECT_CAPTURE_CONSENT, consentLockKey, consentRowsMatching, grantableConsentTexts, type ConsentPolicy, type ConsentTexts,
  isConsentRowCurrent, type ObjectCapturePurpose, objectCaptureRequiredVersion,
} from '../users/consent';
import { isPhotoModelAssetTier } from './evidence-purpose';
import { LIVE_EVIDENCE } from './evidence-sql';
import { type ProcessedFrame, processFrame } from './evidence-frames';
import { frameHttpError } from './frame-errors';

/** Unexpired scan-frame sets one product may hold at once. OC-10a: the product's photo set (PRODUCT_PHOTOS) is not one of them. */
export const EVIDENCE_PRODUCT_LIMIT = 20;
/** Statuses of a root scan that may still receive evidence (not VALIDATED: an approved model needs none). */
export const EVIDENCE_ASSET_STATUSES = ['PENDING', 'CONVERTING', 'VALIDATING', 'ADMIN_REVIEW', 'REJECTED', 'FAILED'] as const;
/**
 * While an upload writes its objects the row carries this lease, so the sweep cannot purge it half-written (an object written
 * after the purge would have no row). The upload clears it when it ends; after a crash it lapses and the sweep takes the row.
 */
export const UPLOAD_LEASE_SECONDS = 600; // literal in the INSERT below
/** The upload stops writing well inside its lease. */
const UPLOAD_WRITE_BUDGET_MS = 300_000;

export interface FrameRecord {
  width: number;
  height: number;
  bytes: number;
  sha256: string;
}

export interface EvidenceSet {
  id: string;
  productId: string | null;
  assetId: string | null;
  frameCount: number;
  frames: FrameRecord[];
  consentVersion: number;
  /** OC-08d consent review: who uploaded the set (whose consent covers it); null once that account is gone. */
  uploadedById: string | null;
  createdAt: Date;
  expiresAt: Date;
}

export interface EvidenceUpload {
  vendorId: string;
  productId: string;
  assetId: string;
  userId: string;
  frames: Buffer[];
}

export const EVIDENCE_UNAVAILABLE = { code: 'EVIDENCE_STORAGE_UNAVAILABLE', message: 'Photo storage for scans is not available right now; the scan itself is not affected.' };
const unavailable = () => new ServiceUnavailableException(EVIDENCE_UNAVAILABLE);
const notFound = () => new NotFoundException({ code: 'NOT_FOUND', message: 'Not found.' });

/**
 * OC-05: capture evidence, the photos kept beside a root scan. Every path except the sweep only moves `expiresAt` to now;
 * the sweep (`CaptureEvidenceSweep`) is the one place that deletes objects. Nothing here returns, logs or audits an object key,
 * a link or image bytes, with two exceptions that return bytes and nothing else: `readFrames`, the in-process reader for the
 * API's own model calls, and `readFrame` (OC-09 A2), one frame of a live set for the admin evidence proxy
 * (`admin/admin-asset-evidence.controller.ts`: to an admin whose role may decide on models, after that admin's audited first
 * look at the set) and for the vendor's product-photo proxy (`product-photo-set.controller.ts`: one photo of the product's
 * live PRODUCT_PHOTOS set, to the users of the vendor that owns it, OC-10a D3/D8). No link is ever handed out.
 */
@Injectable()
export class CaptureEvidenceService {
  private readonly log = new Logger(CaptureEvidenceService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: EvidenceStorage,
    private readonly audit: AuditService,
    @Inject(CONSENT_POLICY) private readonly policy: ConsentPolicy,
    // OC-08d consent review: which texts can be granted here now (in production only released ones).
    @Inject(CONSENT_TEXTS) private readonly texts: ConsentTexts,
    private readonly config: AppConfigService,
  ) {}

  get enabled(): boolean {
    return this.storage.enabled;
  }

  /**
   * OC-08 part 4: the caller's current OBJECT_CAPTURE consent, granted on `vendor/consents/object-capture` (no route here ever
   * writes one). Always enforced. OC-08c: also for a route that sends photos to the model without keeping them (the pre-check).
   * Throws 400 OBJECT_CAPTURE_CONSENT_REQUIRED / OUTDATED; returns the granted version.
   *
   * OC-10a (review B2): the version needed depends on what the photos are for (`objectCaptureRequiredVersion`): scan frames 1,
   * product photos 2. A grant of version 1 is OUTDATED for product photos.
   */
  assertObjectCaptureConsent(userId: string, purpose: ObjectCapturePurpose = 'SCAN_FRAMES'): Promise<number> {
    return this.objectCaptureConsentVersion(this.prisma, userId, purpose);
  }

  /**
   * The same check on the caller's client (a transaction that holds the person's consent lock). Returns the version a set
   * records: the newest matching row's.
   *
   * OC-08d consent review: a row counts only when it is a grant of a text that can be granted here now, with version, locale
   * AND sha256 all equal to that text's (`grantableConsentTexts` from the purpose's version to `latest`, `consentRowsMatching`).
   * A row of a draft whose wording changed at its release (same version, another sha), or of a locale whose text is not
   * grantable here, is OUTDATED: the person is asked to grant again. Every OBJECT_CAPTURE use goes through here.
   */
  async objectCaptureConsentVersion(db: Pick<Prisma.TransactionClient, 'userConsent'>, userId: string, purpose: ObjectCapturePurpose = 'SCAN_FRAMES'): Promise<number> {
    const required = objectCaptureRequiredVersion(this.policy, purpose);
    const details = { requiredVersion: required, latestVersion: this.policy.latest.OBJECT_CAPTURE };
    // A row without the text's hash was written by the upload itself before 08a, from a bare number the client sent: it
    // never went through a grant, so it does not count.
    const rows = await db.userConsent.findMany({
      where: { userId, type: ConsentType.OBJECT_CAPTURE, withdrawnAt: null, textSha256: { not: null } },
      select: { textVersion: true, withdrawnAt: true, locale: true, textSha256: true },
    });
    if (rows.length === 0) {
      throw new BadRequestException({ code: 'OBJECT_CAPTURE_CONSENT_REQUIRED', message: purpose === 'SCAN_FRAMES' ? 'Consent to keep the scan photos is required.' : 'Consent to keep the product photos is required.', details });
    }
    const grantable = grantableConsentTexts(this.texts, OBJECT_CAPTURE_CONSENT, required, this.policy.latest.OBJECT_CAPTURE, this.config.isProduction);
    const current = consentRowsMatching(rows.filter((row) => isConsentRowCurrent('OBJECT_CAPTURE', row, required)), grantable);
    if (current.length === 0) {
      throw new BadRequestException({ code: 'OBJECT_CAPTURE_CONSENT_OUTDATED', message: 'The consent given is for an older text; it has to be given again.', details });
    }
    return Math.max(...current.map((row) => row.textVersion!));
  }

  /**
   * §4 order of writes, so that no object exists without a row:
   *  0. every frame is processed (one at a time) before anything is written; a bad frame refuses the whole request;
   *  1. one transaction under the product lock, then the asset lock, then the uploader's consent lock: re-check, the consent
   *     (read, never written), expire the asset's earlier set, the product limit, the row (frames empty, under the upload lease);
   *  2. the objects;
   *  3. `frames` filled and the lease released. A failure in 2 or 3 expires the row: the sweep removes what was written.
   */
  async upload(input: EvidenceUpload): Promise<{ id: string; frames: number; expiresAt: string }> {
    if (input.frames.length < 1 || input.frames.length > EVIDENCE_MAX_FRAMES) {
      throw new BadRequestException({ code: 'FRAMES_COUNT', message: `Attach 1–${EVIDENCE_MAX_FRAMES} photos in the "frames" field.` });
    }
    if (!this.storage.enabled) throw unavailable();

    // Cheap checks before any decode (review item 7); the locked re-check below stays authoritative.
    await this.preCheck(input);

    const processed: ProcessedFrame[] = [];
    for (const [index, frame] of input.frames.entries()) {
      try {
        processed.push(await processFrame(frame));
      } catch (error) {
        throw frameHttpError(error, index);
      }
    }

    const row = await this.prisma.$transaction((tx) => this.insertUnderLocks(tx, input, processed.length));

    const started = Date.now();
    let stored: { expires_at: Date; live: boolean } | undefined;
    try {
      for (const [frame, data] of processed.entries()) {
        if (Date.now() - started > UPLOAD_WRITE_BUDGET_MS) throw new Error('upload write budget exceeded');
        await this.storage.putEvidence(row.id, frame, data.data);
      }
      const frames: FrameRecord[] = processed.map(({ width, height, bytes, sha256 }) => ({ width, height, bytes, sha256 }));
      [stored] = await this.prisma.$queryRaw<{ expires_at: Date; live: boolean }[]>`
        UPDATE capture_evidence SET frames = ${JSON.stringify(frames)}::jsonb, purge_lease_until = NULL
        WHERE id = ${row.id} AND purged_at IS NULL
        RETURNING expires_at, expires_at > now() AS live`;
      if (!stored) throw new Error('evidence row vanished');
    } catch {
      await this.expireAfterFailedWrite(row.id);
      throw unavailable();
    }
    // Expired while the objects were written (an approval, a withdrawal): the sweep removes them; nothing is kept.
    if (!stored.live) throw new ConflictException({ code: 'EVIDENCE_EXPIRED', message: 'The scan was approved or the photos withdrawn while they were uploaded; they are not kept.' });
    return { id: row.id, frames: processed.length, expiresAt: stored.expires_at.toISOString() };
  }

  /**
   * Unlocked: the product is the vendor's and live, the asset an eligible root scan, the uploader's consent current. Refuses before
   * any frame is decoded.
   */
  private async preCheck(input: EvidenceUpload): Promise<void> {
    const [product] = await this.prisma.$queryRaw<{ vendor_id: string; deleted_at: Date | null; kind: string }[]>`
      SELECT vendor_id, deleted_at, kind FROM products WHERE id = ${input.productId}`;
    if (!product || product.kind !== 'OBJECT' || product.vendor_id !== input.vendorId || product.deleted_at !== null) throw notFound();
    const [asset] = await this.prisma.$queryRaw<AssetRow[]>`
      SELECT id, status, tier, repair_source_asset_id FROM assets_3d WHERE id = ${input.assetId} AND product_id = ${input.productId}`;
    await assertEligibleAsset(this.prisma, asset);
    await this.objectCaptureConsentVersion(this.prisma, input.userId);
  }

  private async insertUnderLocks(tx: Prisma.TransactionClient, input: EvidenceUpload, frameCount: number) {
    if (!(await lockObjectProduct(tx, input.productId))) throw notFound();
    const [product] = await tx.$queryRaw<{ vendor_id: string; deleted_at: Date | null }[]>`
      SELECT vendor_id, deleted_at FROM products WHERE id = ${input.productId}`;
    if (!product || product.vendor_id !== input.vendorId || product.deleted_at !== null) throw notFound();
    // The guard read the vendor before the body; a suspension or a removed member since then is honoured here.
    const [standing] = await tx.$queryRaw<{ status: string; member: boolean }[]>`
      SELECT v.status::text AS status,
             EXISTS (SELECT 1 FROM vendor_members m WHERE m.vendor_id = v.id AND m.user_id = ${input.userId}) AS member
      FROM vendor_profiles v WHERE v.id = ${input.vendorId}`;
    if (!standing?.member) throw new ForbiddenException({ code: 'VENDOR_MEMBERSHIP_ENDED', message: 'You are no longer a member of this vendor team.' });
    if (standing.status !== 'APPROVED') throw new ForbiddenException({ code: 'VENDOR_NOT_APPROVED', status: standing.status, message: 'Your vendor application has not been approved yet.' });
    // Second lock of the approve order (product, then asset).
    const [asset] = await tx.$queryRaw<AssetRow[]>`
      SELECT id, status, tier, repair_source_asset_id FROM assets_3d
      WHERE id = ${input.assetId} AND product_id = ${input.productId} FOR UPDATE`;
    const eligible = await assertEligibleAsset(tx, asset);
    // The consent lock that grant and withdrawal take: a withdrawal either commits before this read (the upload is refused) or
    // waits for this transaction and then expires the new set. Taken before the first capture_evidence statement, so this
    // transaction never holds an evidence row while it waits (no deadlock with the withdrawal, which locks those rows).
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${consentLockKey(input.userId)}, 0))`;
    const consentVersion = await this.objectCaptureConsentVersion(tx, input.userId);
    // One live set per asset: the earlier one goes.
    await tx.$executeRaw`
      UPDATE capture_evidence SET expires_at = LEAST(expires_at, date_trunc('milliseconds', now()))
      WHERE asset_id = ${eligible.id} AND purged_at IS NULL AND expires_at > now()`;
    const [counted] = await tx.$queryRaw<{ live: number }[]>`
      SELECT count(*)::int AS live FROM capture_evidence
      WHERE product_id = ${input.productId} AND purpose = 'SCAN_FRAMES' AND purged_at IS NULL AND expires_at > now()`;
    if ((counted?.live ?? 0) >= EVIDENCE_PRODUCT_LIMIT) {
      throw new ConflictException({ code: 'EVIDENCE_LIMIT', message: `A product keeps at most ${EVIDENCE_PRODUCT_LIMIT} photo sets at a time.`, details: { limit: EVIDENCE_PRODUCT_LIMIT } });
    }
    const id = randomUUID();
    // createdAt and expiresAt from the database clock, in one statement.
    const [row] = await tx.$queryRaw<{ id: string; expires_at: Date }[]>`
      INSERT INTO capture_evidence (id, vendor_id, product_id, asset_id, uploaded_by_id, frame_count, frames, consent_version, created_at, expires_at, purge_lease_until)
      VALUES (${id}, ${input.vendorId}, ${input.productId}, ${eligible.id}, ${input.userId}, ${frameCount}, '[]'::jsonb, ${consentVersion}, now(), now() + interval '30 days', now() + interval '600 seconds')
      RETURNING id, expires_at`;
    return { id: row!.id, expiresAt: row!.expires_at };
  }

  /** Best effort: if even this fails the row keeps its 30 days and its lease lapses, so the sweep still takes it in time. */
  private async expireAfterFailedWrite(id: string): Promise<void> {
    try {
      await this.prisma.$executeRaw`
        UPDATE capture_evidence SET expires_at = LEAST(expires_at, date_trunc('milliseconds', now())), purge_lease_until = NULL WHERE id = ${id}`;
    } catch {
      this.log.error('Capture evidence: a failed upload could not be expired; the sweep takes it when its upload lease lapses.');
    }
  }

  /**
   * §5 approval: inside the approve transaction (the caller holds the product lock, then the asset). Approving a repair child
   * expires the evidence of the scan it came from; approving a root expires its own.
   *
   * OC-10a (spec D2, review B1): a photo model has no evidence under its asset id, so the rule above would let its photos
   * outlive the approval. Approving an asset of the photo-model tier therefore also expires the product's live PRODUCT_PHOTOS
   * set, in the same transaction. Approving a scan leaves the product set alone.
   *
   * Part 10: `photoSetId` is the set the model was BUILT FROM (the accepted version's run's `evidence_id`, which the admin
   * approve reads through `PhotoModelAdminReview.approvalFacts`): exactly that set expires, and only when it is this
   * product's PRODUCT_PHOTOS set. Without it NOTHING of the product's sets expires (review M1 b; logged): the product's live
   * set may be a newer run's, and the approve refuses a photo model no version names before it gets here.
   */
  async expireForApprovedAsset(
    tx: Pick<Prisma.TransactionClient, '$executeRaw'>,
    asset: { id: string; repairSourceAssetId: string | null; productId?: string | null; tier?: string | null },
    photoSetId: string | null = null,
  ): Promise<number> {
    const root = asset.repairSourceAssetId ?? asset.id;
    const scans = await tx.$executeRaw`
      UPDATE capture_evidence SET expires_at = LEAST(expires_at, date_trunc('milliseconds', now()))
      WHERE asset_id = ${root} AND purged_at IS NULL AND expires_at > now()`;
    if (!isPhotoModelAssetTier(asset.tier) || !asset.productId) return scans;
    if (photoSetId === null) {
      // Review of part 10 (M1 b): without the set it was built from, nothing of the product's photo sets is expired. The
      // product's live set may belong to an unrelated, newer run; guessing it would end that run. The approve refuses such
      // an asset anyway (PHOTO_MODEL_NOT_LINKED), so this is reached only by a caller that skipped that check.
      this.log.warn(`Capture evidence: a photo model (${asset.id}) was approved without the set it was built from; no photo set was expired.`);
      return scans;
    }
    const photos = await tx.$executeRaw`
      UPDATE capture_evidence SET expires_at = LEAST(expires_at, date_trunc('milliseconds', now()))
      WHERE id = ${photoSetId} AND product_id = ${asset.productId} AND purpose = 'PRODUCT_PHOTOS' AND purged_at IS NULL AND expires_at > now()`;
    return scans + photos;
  }

  /** The vendor withdraws a set: it expires at once. Repeating it is fine; another vendor's set is 404. */
  async withdrawByVendor(vendorId: string, id: string): Promise<void> {
    const rows = await this.prisma.$queryRaw<{ id: string }[]>`
      UPDATE capture_evidence SET expires_at = LEAST(expires_at, date_trunc('milliseconds', now()))
      WHERE id = ${id} AND vendor_id = ${vendorId} RETURNING id`;
    if (rows.length === 0) throw notFound();
  }

  /** A deletion request served by an admin (no endpoint yet, OC-09): expires the set and leaves an audit record. */
  async expireByAdmin(id: string, adminId: string): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      const rows = await tx.$queryRaw<{ id: string; product_id: string | null; asset_id: string | null; frame_count: number }[]>`
        UPDATE capture_evidence SET expires_at = LEAST(expires_at, date_trunc('milliseconds', now()))
        WHERE id = ${id} RETURNING id, product_id, asset_id, frame_count`;
      const row = rows[0];
      if (!row) throw notFound();
      await this.audit.record(
        { actorId: adminId, action: 'capture_evidence.expire', targetType: 'capture_evidence', targetId: row.id, metadata: { productId: row.product_id, assetId: row.asset_id, frameCount: row.frame_count } },
        tx,
      );
    });
  }

  /**
   * OC-08 part 4: expires every live set the user uploaded, inside the caller's transaction (the OBJECT_CAPTURE withdrawal in
   * `ConsentsService`, which holds the user's consent lock and writes the consent change). Sets of other users are untouched.
   * Objects are never deleted here: the sweep does that. Returns the number of sets expired; a repeat expires none.
   */
  async expireLiveSetsOfUser(tx: Pick<Prisma.TransactionClient, '$executeRaw'>, userId: string): Promise<number> {
    return tx.$executeRaw`
      UPDATE capture_evidence SET expires_at = LEAST(expires_at, date_trunc('milliseconds', now()))
      WHERE uploaded_by_id = ${userId} AND purged_at IS NULL AND expires_at > now()`;
  }

  /**
   * §6 the live sets of a scan (a repair child resolves to its root), newest first. A set the sweep would take (expired,
   * owner gone, product soft-deleted, upload unfinished) is absent whether or not the sweep ran (`LIVE_EVIDENCE`).
   */
  async forAsset(assetId: string): Promise<EvidenceSet[]> {
    const rows = await this.prisma.$queryRaw<LiveRow[]>`
      SELECT e.id, e.product_id, e.asset_id, e.frame_count, e.frames, e.consent_version, e.created_at, e.expires_at, e.uploaded_by_id
      FROM capture_evidence e LEFT JOIN products p ON p.id = e.product_id
      WHERE e.asset_id = COALESCE((SELECT repair_source_asset_id FROM assets_3d WHERE id = ${assetId}), ${assetId})
        AND ${LIVE_EVIDENCE}
      ORDER BY e.created_at DESC, e.id`;
    return rows.map(toSet);
  }

  /**
   * §6 the frames of one live set, in key order, for the API's own model calls. Never sent to a client. OC-08d: `only` reads
   * just those frame indexes, in the order given (the leave check reads only the frames it sends); an index the set does not
   * have is 404. As in `readFrame`: a storage failure is 503 without the storage error (it can name a key), or 404 when the set
   * died meanwhile; a frame that does not match its recorded hash throws a plain error (a caller counts it as unreadable).
   */
  async readFrames(id: string, only?: readonly number[]): Promise<Buffer[]> {
    const set = await this.liveSet(id);
    if (!set) throw notFound();
    if (!this.storage.enabled) throw unavailable();
    const indexes = only ?? set.frames.map((_, index) => index);
    if (indexes.some((index) => !Number.isInteger(index) || index < 0 || set.frames[index] === undefined)) throw notFound();
    const frames: Buffer[] = [];
    for (const frame of indexes) {
      const record = set.frames[frame]!;
      let data: Buffer;
      try {
        data = await this.storage.getEvidence(set.id, frame);
      } catch {
        // Nothing of the storage error is passed on (it can name a key).
        throw (await this.liveSet(id)) ? unavailable() : notFound();
      }
      if (createHash('sha256').update(data).digest('hex') !== record.sha256) throw new Error('capture evidence: a frame does not match its record');
      frames.push(data);
    }
    // Expired while it was read (approval, withdrawal): not handed out.
    if (!(await this.liveSet(id))) throw notFound();
    return frames;
  }

  /**
   * OC-09 A2: one frame of one live set, for the admin evidence proxy; the only reader besides `readFrames`. Its callers are
   * the only routes that send a frame to a client: that proxy, and (OC-10a D3/D8) the vendor's own product-photo proxy
   * (`product-photo-set.controller.ts`, the product's live PRODUCT_PHOTOS set, to the users of the vendor that owns it). It reads a single object (never the whole set), checks it against its
   * recorded hash, and looks at the set before and after the read: a set that is not live at either moment (expired, withdrawn,
   * approved, its product deleted, its owner gone) answers 404 and no byte is returned. A frame number outside the set is 404
   * too. A storage failure is 503, or 404 when the set died meanwhile (the sweep may have taken the object).
   */
  async readFrame(id: string, frame: number): Promise<{ data: Buffer; contentType: 'image/jpeg'; width: number; height: number }> {
    const set = await this.liveSet(id);
    const record = Number.isInteger(frame) && frame >= 0 ? set?.frames[frame] : undefined;
    if (!set || !record) throw notFound();
    if (!this.storage.enabled) throw unavailable();
    let data: Buffer;
    try {
      data = await this.storage.getEvidence(set.id, frame);
    } catch {
      // Nothing of the storage error is passed on (it can name a key).
      throw (await this.liveSet(id)) ? unavailable() : notFound();
    }
    if (createHash('sha256').update(data).digest('hex') !== record.sha256) throw new Error('capture evidence: a frame does not match its record');
    // Expired while it was read (approval, withdrawal): not handed out.
    if (!(await this.liveSet(id))) throw notFound();
    return { data, contentType: 'image/jpeg', width: record.width, height: record.height };
  }

  private async liveSet(id: string): Promise<EvidenceSet | null> {
    const [row] = await this.prisma.$queryRaw<LiveRow[]>`
      SELECT e.id, e.product_id, e.asset_id, e.frame_count, e.frames, e.consent_version, e.created_at, e.expires_at, e.uploaded_by_id
      FROM capture_evidence e LEFT JOIN products p ON p.id = e.product_id
      WHERE e.id = ${id} AND ${LIVE_EVIDENCE}`;
    return row ? toSet(row) : null;
  }
}

interface LiveRow {
  id: string;
  product_id: string | null;
  asset_id: string | null;
  frame_count: number;
  frames: unknown;
  consent_version: number;
  created_at: Date;
  expires_at: Date;
  uploaded_by_id?: string | null;
}

function toSet(row: LiveRow): EvidenceSet {
  const frames = Array.isArray(row.frames) ? (row.frames as FrameRecord[]) : [];
  return {
    id: row.id,
    productId: row.product_id,
    assetId: row.asset_id,
    frameCount: row.frame_count,
    frames: frames.map(({ width, height, bytes, sha256 }) => ({ width, height, bytes, sha256 })),
    consentVersion: row.consent_version,
    uploadedById: row.uploaded_by_id ?? null,
    createdAt: row.created_at,
    expiresAt: row.expires_at,
  };
}

interface AssetRow {
  id: string;
  status: string;
  tier: string;
  repair_source_asset_id: string | null;
}

/** The asset rules of §4, shared by the unlocked pre-check and the locked re-check. */
async function assertEligibleAsset(db: Pick<Prisma.TransactionClient, '$queryRaw'>, asset: AssetRow | undefined): Promise<AssetRow> {
  if (!asset) throw notFound();
  if (asset.repair_source_asset_id !== null || asset.tier !== 'TIER3_VENDOR_SCAN') {
    throw new BadRequestException({ code: 'EVIDENCE_ASSET_INVALID', field: 'assetId', message: 'Photos belong to an uploaded scan, not to a repaired or generated version.' });
  }
  const [approvedChild] = await db.$queryRaw<{ id: string }[]>`
    SELECT id FROM assets_3d WHERE repair_source_asset_id = ${asset.id} AND status = 'VALIDATED' LIMIT 1`;
  if (!(EVIDENCE_ASSET_STATUSES as readonly string[]).includes(asset.status) || approvedChild) {
    throw new ConflictException({ code: 'EVIDENCE_ASSET_APPROVED', message: 'This scan is already approved; its photos are no longer kept.' });
  }
  return asset;
}
