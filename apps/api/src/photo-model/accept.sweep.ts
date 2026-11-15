import { InjectQueue } from '@nestjs/bullmq';
import { Inject, Injectable, Logger, type OnApplicationBootstrap, type OnModuleDestroy } from '@nestjs/common';
import { ASSET_JOB_OPTIONS, ASSET_QUEUE, type AssetJob } from '@keyif/jobs';
import { type Queue } from 'bullmq';
import { processAssetJob } from '../assets/asset-intake';
import { AuditService } from '../audit/audit.service';
import { AssetTier, type Prisma } from '../generated/prisma/client';
import { AppConfigService } from '../config/app-config.service';
import { PrismaService } from '../prisma/prisma.service';
import { StorageService } from '../storage/storage.service';
import { CONSENT_POLICY, type ConsentPolicy, objectCaptureRequiredVersion } from '../users/consent';
import { PhotoModelAcceptStore } from './accept-store';
import { PhotoModelRunStore } from './run-store';
import { PHOTO_MODEL_PURGE_BATCH, PHOTO_MODEL_PURGE_TICK_MS } from './runner-rules';

/** The asset's reason when its photos or a consent were withdrawn while it waited for the team (M3); the admin and the vendor read it. */
export const CONSENT_GONE_REJECTION = 'Fotoğraflar ya da kullanım izni geri çekildi; bu model yayımlanamaz. (PHOTO_MODEL_CONSENT_GONE)';
/** Review of 82ad7418 (m1): the reason code of that automatic rejection, in its audit entry's metadata. */
export const CONSENT_GONE_CODE = 'PHOTO_MODEL_CONSENT_GONE';
/** The `actor_id` of an audit entry the system wrote (no person decided). The audit log shows it as is. */
export const SYSTEM_AUDIT_ACTOR = 'system';
/**
 * Review of 82ad7418 (m1): where a count of a vendor's rejected models must leave out the accept sweep's automatic
 * rejections (the photos or a consent were withdrawn: nothing the vendor's model did). Spelled with `OR` so that a row with
 * no reason is not dropped by SQL's NULL rules.
 */
export const NOT_A_SYSTEM_REJECTION: Prisma.Asset3DWhereInput = {
  OR: [{ tier: { not: AssetTier.TIER3_PHOTO_MODEL } }, { rejectionReason: null }, { rejectionReason: { not: CONSENT_GONE_REJECTION } }],
};
/** The asset's reason when its process-asset job could not be confirmed queued after its re-sends (M2). */
export const ENQUEUE_ABANDONED_REASON = 'Model işlenmek üzere kuyruğa alınamadı; sürümü yeniden onaylayın. (PHOTO_MODEL_NOT_QUEUED)';

export interface PhotoModelAcceptSweepResult {
  /** M3: models in review rejected because their photos or a consent are gone. */
  rejected: number;
  /** M2: process-asset jobs sent again, and assets failed after the last re-send. */
  resent: number;
  abandoned: number;
  /** M4: orphan copies deleted; accepts whose files were deleted; deletes that failed (tried again on a later pass). */
  orphans: number;
  deleted: number;
  failed: number;
}

/**
 * OC-10a part 10 review (M2, M3, M4): what happens to an accepted photo model after the accept, on its own timer (60 s;
 * off under NODE_ENV=test, where checks call `runOnce`), whatever `PHOTO_MODEL_ENABLED` says:
 *  1. M3: a model in ADMIN_REVIEW whose photo set ended or whose uploader's or accepting user's consent no longer holds is
 *     REJECTED with a reason the team and the vendor read, and its run is READY again (it ends anyway with its set).
 *  2. M2: a job not confirmed queued two minutes after the accept is sent again (same job id: a job that did reach the queue
 *     is not doubled); after three re-sends or half an hour the asset is FAILED, so the vendor may accept again.
 *  3. M4: a copy whose accept never committed is deleted; the raw copy and the processed files (`products/<id>/assets/<asset
 *     id>.*`, public) of an asset that does not stand are deleted half an hour after its last change, and the asset no longer
 *     names them. An approved model keeps its files; one on its way or in review is never touched.
 */
@Injectable()
export class PhotoModelAcceptSweep implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly log = new Logger(PhotoModelAcceptSweep.name);
  private timer: NodeJS.Timeout | null = null;
  private running: Promise<PhotoModelAcceptSweepResult> | null = null;
  private stopped = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly accepts: PhotoModelAcceptStore,
    private readonly runs: PhotoModelRunStore,
    private readonly storage: StorageService,
    private readonly config: AppConfigService,
    @Inject(CONSENT_POLICY) private readonly policy: ConsentPolicy,
    @InjectQueue(ASSET_QUEUE) private readonly queue: Pick<Queue<AssetJob>, 'add'>,
    // Review of 82ad7418 (m1): the system rejection's audit entry. Required by Nest DI; optional only for TypeScript (a
    // rejection without it throws, so nothing is rejected without its record).
    private readonly audit?: AuditService,
  ) {}

  onApplicationBootstrap(): void {
    if (this.config.isTest) return;
    this.timer = setInterval(() => void this.tick(), PHOTO_MODEL_PURGE_TICK_MS);
    this.timer.unref();
  }

  async onModuleDestroy(): Promise<void> {
    this.stopped = true;
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    await this.running?.catch(() => undefined);
  }

  runOnce(): Promise<PhotoModelAcceptSweepResult> {
    this.running ??= this.run().finally(() => {
      this.running = null;
    });
    return this.running;
  }

  private async tick(): Promise<void> {
    try {
      await this.runOnce();
    } catch (error) {
      this.log.error(`Photo model accept sweep failed: ${(error as Error)?.name ?? 'error'}`);
    }
  }

  private async run(): Promise<PhotoModelAcceptSweepResult> {
    const result: PhotoModelAcceptSweepResult = { rejected: 0, resent: 0, abandoned: 0, orphans: 0, deleted: 0, failed: 0 };
    const required = objectCaptureRequiredVersion(this.policy, 'PRODUCT_PHOTOS');
    for (const { assetId, productId } of await this.accepts.consentGone(required, PHOTO_MODEL_PURGE_BATCH)) {
      if (this.stopped) return result;
      const rejected = await this.prisma.$transaction(async (tx) => {
        // Review of 82ad7418 (m1): no `reviewed_at`, no `reviewed_by_id`: those mark a person's decision (the vendor insights
        // count rejections by `reviewed_at`; the worker's own rejections leave it empty too). The decision is recorded in
        // the audit log instead, as the system's, with its reason code, in the same transaction.
        const count = await tx.$executeRaw`
          UPDATE assets_3d SET status = 'REJECTED', is_current = false, rejection_reason = ${CONSENT_GONE_REJECTION}, updated_at = now()
          WHERE id = ${assetId} AND status = 'ADMIN_REVIEW' AND tier = 'TIER3_PHOTO_MODEL'`;
        if (count !== 1) return false;
        const runId = await this.runs.readyAfterRejection(assetId, tx);
        if (!this.audit) throw new Error('the accept sweep has no audit service; a system rejection is never written without its record');
        await this.audit.record({
          actorId: SYSTEM_AUDIT_ACTOR, action: 'asset.reject_auto', targetType: 'asset', targetId: assetId, note: CONSENT_GONE_REJECTION,
          metadata: { productId, reasonCode: CONSENT_GONE_CODE, runId, by: 'system' },
        }, tx);
        return true;
      });
      if (rejected) {
        result.rejected++;
        this.log.warn(`Photo model ${assetId} was turned down automatically: its photos or a consent were withdrawn while it waited for review.`);
      }
    }

    for (const due of await this.accepts.dueResends(PHOTO_MODEL_PURGE_BATCH)) {
      if (this.stopped) return result;
      const job = processAssetJob({ id: due.assetId, productId: due.productId, rawObjectKey: due.rawKey, sourceFormat: 'GLB' }, due);
      try {
        // The wait's own job id (the accept's `asset-<id>`, or an admin retry's): a job that did reach the queue is not doubled.
        await this.queue.add(job.type, job, { ...ASSET_JOB_OPTIONS, jobId: due.jobId });
        await this.accepts.markEnqueued(due.assetId);
        result.resent++;
      } catch {
        await this.accepts.noteResend(due.assetId);
        this.log.warn(`Photo model ${due.assetId}: its process-asset job could not be sent again (try ${due.tries + 1}).`);
      }
    }
    result.abandoned = (await this.accepts.abandonStuck(ENQUEUE_ABANDONED_REASON)).length;

    // Review of 82ad7418 (M-B): claimed first (ABANDONED only while still COPYING), deleted only when claimed.
    for (const orphan of await this.accepts.claimOrphanCopies(PHOTO_MODEL_PURGE_BATCH)) {
      if (this.stopped) return result;
      try {
        await this.storage.deleteStrict(orphan.rawKey);
        await this.accepts.markCopyDeleted(orphan.id);
        result.orphans++;
      } catch {
        // The row stays ABANDONED without its delete date: `filesToDelete` takes it again.
        result.failed++;
        this.log.warn(`Photo model accept ${orphan.id}: an orphan copy could not be deleted now; it is tried again.`);
      }
    }

    for (const due of await this.accepts.filesToDelete(PHOTO_MODEL_PURGE_BATCH)) {
      if (this.stopped) return result;
      try {
        await this.storage.deleteStrict(due.rawKey);
        if (due.assetId !== null) {
          const prefix = `products/${due.productId}/assets/`;
          for (const key of await this.storage.listKeys(prefix)) {
            if (key.startsWith(`${prefix}${due.assetId}.`)) await this.storage.deleteStrict(key);
          }
        }
        await this.accepts.markFilesDeleted(due.id, due.assetId);
        result.deleted++;
      } catch {
        // No key and no bucket in the log; the row comes again on a later pass.
        result.failed++;
        this.log.warn(`Photo model accept ${due.id}: its files could not be deleted now; it is tried again.`);
      }
    }
    return result;
  }
}
