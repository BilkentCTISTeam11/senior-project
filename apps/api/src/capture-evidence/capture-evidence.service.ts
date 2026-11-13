import {
  BadRequestException,
  ConflictException,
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
import { isAcceptedObjectCaptureVersion, OBJECT_CAPTURE_CONSENT_LATEST_VERSION, OBJECT_CAPTURE_CONSENT_REQUIRED_VERSION } from '../users/consent';
import { FrameRejectedError, type ProcessedFrame, processFrame } from './evidence-frames';

/** Unexpired sets one product may hold at once. */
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
  createdAt: Date;
  expiresAt: Date;
}

export interface EvidenceUpload {
  vendorId: string;
  productId: string;
  assetId: string;
  userId: string;
  consentVersion: number;
  frames: Buffer[];
}

const unavailable = () =>
  new ServiceUnavailableException({ code: 'EVIDENCE_STORAGE_UNAVAILABLE', message: 'Photo storage for scans is not available right now; the scan itself is not affected.' });
const notFound = () => new NotFoundException({ code: 'NOT_FOUND', message: 'Not found.' });

/**
 * OC-05: capture evidence, the photos kept beside a root scan. Every path except the sweep only moves `expiresAt` to now;
 * the sweep (`CaptureEvidenceSweep`) is the one place that deletes objects. Nothing here returns, logs or audits an object key,
 * a link or image bytes (except `readFrames`, the in-process reader for the API's own model calls).
 */
@Injectable()
export class CaptureEvidenceService {
  private readonly log = new Logger(CaptureEvidenceService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: EvidenceStorage,
    private readonly audit: AuditService,
  ) {}

  get enabled(): boolean {
    return this.storage.enabled;
  }

  /** The consent version must be within required … latest. */
  assertConsentVersion(version: number | undefined): number {
    if (version === undefined) {
      throw new BadRequestException({ code: 'OBJECT_CAPTURE_CONSENT_REQUIRED', message: 'Consent to keep the scan photos is required.', details: { requiredVersion: OBJECT_CAPTURE_CONSENT_REQUIRED_VERSION, latestVersion: OBJECT_CAPTURE_CONSENT_LATEST_VERSION } });
    }
    if (!isAcceptedObjectCaptureVersion(version)) {
      throw new BadRequestException({ code: 'OBJECT_CAPTURE_CONSENT_OUTDATED', message: 'The consent text shown is not an accepted version.', details: { requiredVersion: OBJECT_CAPTURE_CONSENT_REQUIRED_VERSION, latestVersion: OBJECT_CAPTURE_CONSENT_LATEST_VERSION } });
    }
    return version;
  }

  /**
   * §4 order of writes, so that no object exists without a row:
   *  0. every frame is processed (one at a time) before anything is written; a bad frame refuses the whole request;
   *  1. one transaction under the product lock, then the asset lock: re-check, expire the asset's earlier set, the product
   *     limit, the consent, the row (frames empty, under the upload lease);
   *  2. the objects;
   *  3. `frames` filled and the lease released. A failure in 2 or 3 expires the row: the sweep removes what was written.
   */
  async upload(input: EvidenceUpload): Promise<{ id: string; frames: number; expiresAt: string }> {
    const consentVersion = this.assertConsentVersion(input.consentVersion);
    if (input.frames.length < 1 || input.frames.length > EVIDENCE_MAX_FRAMES) {
      throw new BadRequestException({ code: 'FRAMES_COUNT', message: `Attach 1–${EVIDENCE_MAX_FRAMES} photos in the "frames" field.` });
    }
    if (!this.storage.enabled) throw unavailable();

    const processed: ProcessedFrame[] = [];
    for (const [index, frame] of input.frames.entries()) {
      try {
        processed.push(await processFrame(frame));
      } catch (error) {
        if (error instanceof FrameRejectedError) {
          const { code, reason } = error.rejection;
          throw new BadRequestException({
            code,
            message: code === 'IMAGE_FORMAT' ? 'Photos must be JPEG, PNG, WebP or AVIF (convert HEIC to JPEG on the phone).' : 'A photo could not be read.',
            details: { frame: index, reason },
          });
        }
        throw error;
      }
    }

    const row = await this.prisma.$transaction((tx) => this.insertUnderLocks(tx, input, consentVersion, processed.length));

    const started = Date.now();
    try {
      for (const [frame, data] of processed.entries()) {
        if (Date.now() - started > UPLOAD_WRITE_BUDGET_MS) throw new Error('upload write budget exceeded');
        await this.storage.putEvidence(row.id, frame, data.data);
      }
      const frames: FrameRecord[] = processed.map(({ width, height, bytes, sha256 }) => ({ width, height, bytes, sha256 }));
      const filled = await this.prisma.$executeRaw`
        UPDATE capture_evidence SET frames = ${JSON.stringify(frames)}::jsonb, purge_lease_until = NULL
        WHERE id = ${row.id} AND purged_at IS NULL`;
      if (filled !== 1) throw new Error('evidence row vanished');
    } catch {
      await this.expireAfterFailedWrite(row.id);
      throw unavailable();
    }
    return { id: row.id, frames: processed.length, expiresAt: row.expiresAt.toISOString() };
  }

  private async insertUnderLocks(tx: Prisma.TransactionClient, input: EvidenceUpload, consentVersion: number, frameCount: number) {
    if (!(await lockObjectProduct(tx, input.productId))) throw notFound();
    const [product] = await tx.$queryRaw<{ vendor_id: string; deleted_at: Date | null }[]>`
      SELECT vendor_id, deleted_at FROM products WHERE id = ${input.productId}`;
    if (!product || product.vendor_id !== input.vendorId || product.deleted_at !== null) throw notFound();
    // Second lock of the approve order (product, then asset).
    const [asset] = await tx.$queryRaw<{ id: string; status: string; tier: string; repair_source_asset_id: string | null }[]>`
      SELECT id, status, tier, repair_source_asset_id FROM assets_3d
      WHERE id = ${input.assetId} AND product_id = ${input.productId} FOR UPDATE`;
    if (!asset) throw notFound();
    if (asset.repair_source_asset_id !== null || asset.tier !== 'TIER3_VENDOR_SCAN') {
      throw new BadRequestException({ code: 'EVIDENCE_ASSET_INVALID', field: 'assetId', message: 'Photos belong to an uploaded scan, not to a repaired or generated version.' });
    }
    const [approvedChild] = await tx.$queryRaw<{ id: string }[]>`
      SELECT id FROM assets_3d WHERE repair_source_asset_id = ${asset.id} AND status = 'VALIDATED' LIMIT 1`;
    if (!(EVIDENCE_ASSET_STATUSES as readonly string[]).includes(asset.status) || approvedChild) {
      throw new ConflictException({ code: 'EVIDENCE_ASSET_APPROVED', message: 'This scan is already approved; its photos are no longer kept.' });
    }
    // One live set per asset: the earlier one goes.
    await tx.$executeRaw`
      UPDATE capture_evidence SET expires_at = LEAST(expires_at, now())
      WHERE asset_id = ${asset.id} AND purged_at IS NULL AND expires_at > now()`;
    const [counted] = await tx.$queryRaw<{ live: number }[]>`
      SELECT count(*)::int AS live FROM capture_evidence
      WHERE product_id = ${input.productId} AND purged_at IS NULL AND expires_at > now()`;
    if ((counted?.live ?? 0) >= EVIDENCE_PRODUCT_LIMIT) {
      throw new ConflictException({ code: 'EVIDENCE_LIMIT', message: `A product keeps at most ${EVIDENCE_PRODUCT_LIMIT} photo sets at a time.`, details: { limit: EVIDENCE_PRODUCT_LIMIT } });
    }
    const consents = await tx.userConsent.findMany({ where: { userId: input.userId, type: ConsentType.OBJECT_CAPTURE, withdrawnAt: null }, select: { textVersion: true } });
    if (!consents.some((c) => (c.textVersion ?? 0) >= consentVersion)) {
      await tx.userConsent.create({ data: { userId: input.userId, type: ConsentType.OBJECT_CAPTURE, textVersion: consentVersion } });
    }
    const id = randomUUID();
    // createdAt and expiresAt from the database clock, in one statement.
    const [row] = await tx.$queryRaw<{ id: string; expires_at: Date }[]>`
      INSERT INTO capture_evidence (id, vendor_id, product_id, asset_id, uploaded_by_id, frame_count, frames, consent_version, created_at, expires_at, purge_lease_until)
      VALUES (${id}, ${input.vendorId}, ${input.productId}, ${asset.id}, ${input.userId}, ${frameCount}, '[]'::jsonb, ${consentVersion}, now(), now() + interval '30 days', now() + interval '600 seconds')
      RETURNING id, expires_at`;
    return { id: row!.id, expiresAt: row!.expires_at };
  }

  /** Best effort: if even this fails the row keeps its 30 days and its lease lapses, so the sweep still takes it in time. */
  private async expireAfterFailedWrite(id: string): Promise<void> {
    try {
      await this.prisma.$executeRaw`
        UPDATE capture_evidence SET expires_at = LEAST(expires_at, now()), purge_lease_until = NULL WHERE id = ${id}`;
    } catch {
      this.log.error('Capture evidence: a failed upload could not be expired; the sweep takes it when its upload lease lapses.');
    }
  }

  /**
   * §5 approval: inside the approve transaction (the caller holds the product lock, then the asset). Approving a repair child
   * expires the evidence of the scan it came from; approving a root expires its own.
   */
  async expireForApprovedAsset(tx: Prisma.TransactionClient, asset: { id: string; repairSourceAssetId: string | null }): Promise<number> {
    const root = asset.repairSourceAssetId ?? asset.id;
    return tx.$executeRaw`
      UPDATE capture_evidence SET expires_at = LEAST(expires_at, now())
      WHERE asset_id = ${root} AND purged_at IS NULL AND expires_at > now()`;
  }

  /** The vendor withdraws a set: it expires at once. Repeating it is fine; another vendor's set is 404. */
  async withdrawByVendor(vendorId: string, id: string): Promise<void> {
    const rows = await this.prisma.$queryRaw<{ id: string }[]>`
      UPDATE capture_evidence SET expires_at = LEAST(expires_at, now())
      WHERE id = ${id} AND vendor_id = ${vendorId} RETURNING id`;
    if (rows.length === 0) throw notFound();
  }

  /** A deletion request served by an admin (no endpoint yet, OC-09): expires the set and leaves an audit record. */
  async expireByAdmin(id: string, adminId: string): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      const rows = await tx.$queryRaw<{ id: string; product_id: string | null; asset_id: string | null; frame_count: number }[]>`
        UPDATE capture_evidence SET expires_at = LEAST(expires_at, now())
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
   * §3 withdrawal of OBJECT_CAPTURE consent: marks the consent withdrawn and expires every unpurged set the user uploaded, in one
   * transaction. The vendor-facing endpoint belongs to OC-06.
   */
  async withdrawConsent(userId: string): Promise<{ expired: number }> {
    return this.prisma.$transaction(async (tx) => {
      await tx.userConsent.updateMany({ where: { userId, type: ConsentType.OBJECT_CAPTURE, withdrawnAt: null }, data: { withdrawnAt: new Date() } });
      const expired = await tx.$executeRaw`
        UPDATE capture_evidence SET expires_at = LEAST(expires_at, now())
        WHERE uploaded_by_id = ${userId} AND purged_at IS NULL AND expires_at > now()`;
      return { expired };
    });
  }

  /**
   * §6 the live sets of a scan (a repair child resolves to its root), newest first. Expired sets are absent whether or not
   * the sweep ran; so is a set whose objects are not all written yet.
   */
  async forAsset(assetId: string): Promise<EvidenceSet[]> {
    const rows = await this.prisma.$queryRaw<LiveRow[]>`
      SELECT id, product_id, asset_id, frame_count, frames, consent_version, created_at, expires_at FROM capture_evidence
      WHERE asset_id = COALESCE((SELECT repair_source_asset_id FROM assets_3d WHERE id = ${assetId}), ${assetId})
        AND purged_at IS NULL AND expires_at > now() AND jsonb_array_length(frames) = frame_count
      ORDER BY created_at DESC, id`;
    return rows.map(toSet);
  }

  /** §6 the frames of one live set, in key order, for the API's own model calls. Never sent to a client. */
  async readFrames(id: string): Promise<Buffer[]> {
    const set = await this.liveSet(id);
    if (!set) throw notFound();
    if (!this.storage.enabled) throw unavailable();
    const frames: Buffer[] = [];
    for (const [frame, record] of set.frames.entries()) {
      const data = await this.storage.getEvidence(set.id, frame);
      if (createHash('sha256').update(data).digest('hex') !== record.sha256) throw new Error('capture evidence: a frame does not match its record');
      frames.push(data);
    }
    // Expired while it was read (approval, withdrawal): not handed out.
    if (!(await this.liveSet(id))) throw notFound();
    return frames;
  }

  private async liveSet(id: string): Promise<EvidenceSet | null> {
    const [row] = await this.prisma.$queryRaw<LiveRow[]>`
      SELECT id, product_id, asset_id, frame_count, frames, consent_version, created_at, expires_at FROM capture_evidence
      WHERE id = ${id} AND purged_at IS NULL AND expires_at > now() AND jsonb_array_length(frames) = frame_count`;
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
    createdAt: row.created_at,
    expiresAt: row.expires_at,
  };
}
