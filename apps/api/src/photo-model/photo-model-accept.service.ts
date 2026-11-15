import { InjectQueue } from '@nestjs/bullmq';
import { BadRequestException, ConflictException, HttpException, Injectable, Logger, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { ASSET_QUEUE, type AssetJob } from '@keyif/jobs';
import { type Queue } from 'bullmq';
import { createAssetVersion, enqueueAssetJob, type EnqueueRefusalText, processAssetJob, putRawModelAt, rawModelFormat, rawModelKey } from '../assets/asset-intake';
import { lockObjectProduct } from '../assets/object-promotion';
import { CaptureEvidenceService } from '../capture-evidence/capture-evidence.service';
import { ProductPhotoSetService } from '../capture-evidence/product-photo-set.service';
import { AssetSourceFormat, AssetStatus, AssetTier, type Prisma } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { type PhotoModelObject, ReviewObjectError, StorageService } from '../storage/storage.service';
import { consentLockKey } from '../users/consent';
import { acceptanceRecord, acceptRequirements, missingForAccept, parseAcceptBody } from './accept-rules';
import { PhotoModelAcceptStore } from './accept-store';
import { PhotoModelService, retryOnDeadlock } from './photo-model.service';
import { PhotoModelRoundStore } from './round-store';
import { PhotoModelRunStore, type PhotoModelVersionRow } from './run-store';
import { type VendorPhotoModelView } from './vendor-projection';

const notFound = () => new NotFoundException({ code: 'NOT_FOUND', message: 'Not found.' });
const conflict = (code: string, message: string, details?: Record<string, unknown>) => new ConflictException({ code, message, ...(details ? { details } : {}) });

/** The 409s of the run's state, shared by the check before the copy and the one under the locks. */
const REFUSAL = {
  NO_RUN: () => conflict('PHOTO_MODEL_NO_RUN', 'This product has no model run.'),
  WORKING: () => conflict('PHOTO_MODEL_WORKING', 'A round is being worked on; wait until its model is shown.'),
  RUN_ENDING: () => conflict('PHOTO_MODEL_RUN_ENDING', 'The photos of this run have ended; its model files are about to be deleted.'),
  IN_REVIEW: () => conflict('PHOTO_MODEL_IN_REVIEW', 'A model of this run is being reviewed; another cannot be accepted now.'),
  VERSION_UNKNOWN: notFound,
  VERSION_UNAVAILABLE: () => conflict('PHOTO_MODEL_VERSION_UNAVAILABLE', 'This version cannot be accepted: it is not a finished model, or its files are gone.'),
} as const;

/** Review minor 7: an accept whose job the queue refused says "accept again", not "upload again". */
export const ACCEPT_ENQUEUE_REFUSAL: EnqueueRefusalText = {
  reason: 'Kuyruğa eklenemedi; modeli yeniden onaylayın.',
  message: 'The 3D queue is unavailable; accept the version again later.',
};

/** Thrown inside the accept's transaction to roll it back with the route's answer. */
class AcceptRefused extends Error {
  constructor(readonly answer: HttpException) { super(answer.message); }
}

/**
 * OC-10a part 10 (spec D3, D5, D10; owner answers 3 and 4): the vendor accepts a version of the photo model. It becomes the
 * product's newest 3D asset, of tier TIER3_PHOTO_MODEL, and goes through the ordinary pipeline (`process-asset`: the file
 * checks at the product's declared size, the mobile and USDZ files, ADMIN_REVIEW); an admin sees it only from here on.
 *
 * The asset is a COPY: the version's normalised GLB is read from the review bucket (its key, size and sha checked by
 * `getPhotoModelObject`), sniffed and capped like an upload, and stored under the product's raw prefix with the upload's
 * key scheme (`asset-intake.ts`, shared with `VendorAssetsController.upload`). The asset no longer depends on the run; the
 * run's own files go with its photo set (D8).
 */
@Injectable()
export class PhotoModelAcceptService {
  private readonly log = new Logger(PhotoModelAcceptService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly photoModel: PhotoModelService,
    private readonly runs: PhotoModelRunStore,
    private readonly rounds: PhotoModelRoundStore,
    private readonly sets: ProductPhotoSetService,
    private readonly evidence: CaptureEvidenceService,
    private readonly storage: StorageService,
    @InjectQueue(ASSET_QUEUE) private readonly queue: Queue<AssetJob>,
    private readonly accepts: PhotoModelAcceptStore,
  ) {}

  /**
   * POST …/photo-model/versions/:versionId/accept. The caller has shown that the product is the vendor's own OBJECT product.
   * In this order, nothing written before step 8:
   *  1. the switch and the vendor list (`assertOpen('read')`: accepting sends nothing to a model and spends nothing);
   *  2. the product's live run of this vendor, idle (READY or ACCEPTED), not ending, and no accepted asset of it on its way to
   *     or in an admin's review (409 PHOTO_MODEL_NO_RUN, PHOTO_MODEL_WORKING, PHOTO_MODEL_RUN_ENDING, PHOTO_MODEL_IN_REVIEW);
   *  3. the version: a version of THAT run (else 404), READY with its files (409 PHOTO_MODEL_VERSION_UNAVAILABLE);
   *  4. consent: the caller's own OBJECT_CAPTURE grant of version 2 (400 OBJECT_CAPTURE_CONSENT_REQUIRED / OUTDATED), the
   *     run's set still the product's live set (409 PHOTO_MODEL_RUN_ENDING) and its uploader's grant (409
   *     PHOTO_SET_CONSENT_OUTDATED): pieces of those photos are in the model that would be published;
   *  5. the body (400 ACCEPT_BODY_INVALID, ACCEPT_CONFIRMATION_UNKNOWN, ACCEPT_LAYER_UNKNOWN with `details.key`), then what
   *     it lacks: 409 PHOTO_MODEL_ACCEPT_INCOMPLETE with `details.unconfirmed` (FAIL codes neither answered nor confirmed),
   *     `details.unconfirmedChecks` (the same codes as `{ code, team }`: team true for a fault of ours, "accept as it is")
   *     and `details.unticked` (unchecked layers not ticked). The statement recorded per confirmed code is the server's own
   *     (`statementOf`: ACCEPTED_AS_IS for a TEAM code, else PRODUCT_IS_LIKE_THIS), whichever of the two the client sent;
   *  6. the version's GLB from the review bucket (409 PHOTO_MODEL_VERSION_UNAVAILABLE when it is not there or not what its
   *     key names; 503 PHOTO_MODEL_FILE_UNAVAILABLE when storage cannot answer), checked as an upload is (`rawModelFormat`: a
   *     GLB under the raw cap; else 409 PHOTO_MODEL_VERSION_UNAVAILABLE);
   *  7. the copy under `products/<id>/raw/…`;
   *  8. ONE transaction: the product lock, the run row locked and everything of step 2 and 3 asked again, the asset row
   *     (PENDING, tier TIER3_PHOTO_MODEL, format GLB, the next version number), the version's accept fields and the run
   *     ACCEPTED (`recordAccept`). A refusal there rolls everything back and deletes the copy (best effort);
   *  9. after the commit, `process-asset` is enqueued; a refused enqueue fails the asset (503 QUEUE_UNAVAILABLE) and the
   *     vendor may accept again (the run is idle, nothing of it is in review).
   * Answers the vendor's projection.
   */
  async accept(input: { vendorId: string; productId: string; versionId: string; userId: string; body: unknown }): Promise<VendorPhotoModelView> {
    this.photoModel.assertOpen(input.vendorId, 'read');
    const run = await this.runs.liveRunForVendor(input.vendorId, input.productId);
    if (!run) throw REFUSAL.NO_RUN();
    if (run.status !== 'READY' && run.status !== 'ACCEPTED') throw REFUSAL.WORKING();
    if (await this.runs.hasAssetInReview(run.id)) throw REFUSAL.IN_REVIEW();
    const version = (await this.runs.versionsForVendor(input.vendorId, run.id)).find((candidate) => candidate.id === input.versionId);
    if (!version) throw notFound();
    if (version.status !== 'READY' || version.filesPurged || !version.glbKey) throw REFUSAL.VERSION_UNAVAILABLE();

    await this.evidence.assertObjectCaptureConsent(input.userId, 'PRODUCT_PHOTOS');
    const set = await this.sets.liveSetOfProduct(input.productId);
    if (!set || set.id !== run.evidenceId) throw REFUSAL.RUN_ENDING();
    if (!(await this.photoModel.setConsentHolds(set))) {
      throw conflict('PHOTO_SET_CONSENT_OUTDATED', 'The consent these photos were uploaded under no longer covers building a model; upload them again.');
    }

    const questions = await this.rounds.questionsForVendor(input.vendorId, run.id, null);
    const requirements = acceptRequirements(version.checks, version.id, questions);
    const parsed = parseAcceptBody(input.body, requirements);
    if (!parsed.ok) {
      const field = parsed.code === 'ACCEPT_LAYER_UNKNOWN' ? 'comparedLayers' : 'confirmations';
      throw new BadRequestException({
        code: parsed.code, field, message: 'Send { confirmations?: { <check code>: "PRODUCT_IS_LIKE_THIS" | "ACCEPTED_AS_IS" }, comparedLayers?: { <layer>: true } } for this version\'s own failed checks and unchecked layers.',
        ...('key' in parsed ? { details: { key: parsed.key, field } } : {}),
      });
    }
    const missing = missingForAccept(requirements, parsed.body);
    if (missing.unconfirmed.length > 0 || missing.unticked.length > 0) {
      throw conflict('PHOTO_MODEL_ACCEPT_INCOMPLETE', 'Confirm every failed check ("the product is like this") or answer its question, and tick every layer you compared with your photos.', missing);
    }

    const file = await this.readModel(version);
    const format = rawModelFormat(file.data, 'model.glb');
    if (format !== AssetSourceFormat.GLB) throw REFUSAL.VERSION_UNAVAILABLE();
    const product = await this.prisma.product.findFirst({ where: { id: input.productId, vendorId: input.vendorId, deletedAt: null }, select: { id: true, width: true, depth: true, height: true } });
    if (!product) throw notFound();
    const uploaderId = set.uploadedById;
    if (uploaderId === null) throw conflict('PHOTO_SET_CONSENT_OUTDATED', 'The consent these photos were uploaded under no longer covers building a model; upload them again.');

    // Review M4: the intended key is recorded BEFORE the copy is written, so a crash between the put and the commit leaves a
    // row the accept sweep finds (COPYING) and deletes the orphan copy by.
    const rawKey = rawModelKey(this.storage, product.id, format);
    const acceptId = await this.accepts.beginCopy({ productId: product.id, runId: run.id, versionId: version.id, rawKey, acceptedById: input.userId });
    let asset: { id: string };
    try {
      await putRawModelAt(this.storage, rawKey, file.data, file.contentType);
      // Minor 6: once more on a deadlock (account deletion can cross the run's row and a user's).
      asset = await retryOnDeadlock(() => this.prisma.$transaction(async (tx) => {
        if (!(await lockObjectProduct(tx, product.id))) throw new AcceptRefused(notFound());
        // Review minor 9 (and M3's order): the consent locks of the caller and the set's uploader, in id order, then their
        // grants read again. A withdrawal takes the same lock before it expires the person's sets, so it cannot slip between
        // this read and the commit; it never takes the product lock, so the order cannot deadlock with it.
        for (const userId of [...new Set([input.userId, uploaderId])].sort()) {
          await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${consentLockKey(userId)}, 0))`;
        }
        await this.consentInTransaction(tx, input.userId, 'caller');
        await this.consentInTransaction(tx, uploaderId, 'uploader');
        const locked = await this.runs.lockForAccept({ vendorId: input.vendorId, productId: product.id, versionId: version.id }, tx);
        if (locked.kind !== 'OK') throw new AcceptRefused(REFUSAL[locked.kind]());
        if (locked.run.id !== run.id || locked.run.evidenceId !== set.id) throw new AcceptRefused(REFUSAL.RUN_ENDING());
        const created = await createAssetVersion(tx, {
          productId: product.id, tier: AssetTier.TIER3_PHOTO_MODEL, sourceFormat: AssetSourceFormat.GLB, rawObjectKey: rawKey, status: AssetStatus.PENDING,
          fileSize: file.data.length,
        });
        const acceptance = acceptanceRecord({ userId: input.userId, at: new Date(), requirements, body: parsed.body });
        // The version keeps its newest accept; minor 1: every asset keeps its own record (its accept row) as well, which also
        // names the earlier asset of the version this accept replaces.
        await this.runs.recordAccept({ runId: run.id, versionId: version.id, assetId: created.id, acceptedById: input.userId, acceptance }, tx);
        await this.accepts.complete({ id: acceptId, assetId: created.id, acceptance: { ...acceptance, assetId: created.id, replacesAssetId: version.assetId } }, tx);
        return created;
      }));
    } catch (error) {
      await this.dropCopyOfUncommitted(acceptId, rawKey);
      if (error instanceof AcceptRefused) throw error.answer;
      throw error;
    }
    this.log.log({ productId: product.id, runId: run.id, versionId: version.id, assetId: asset.id }, 'photo model version accepted');
    try {
      await enqueueAssetJob(this.queue, this.prisma, asset.id, processAssetJob({ id: asset.id, productId: product.id, rawObjectKey: rawKey, sourceFormat: AssetSourceFormat.GLB }, product), ACCEPT_ENQUEUE_REFUSAL);
    } catch (error) {
      // Review of 82ad7418 (M-A 1): the row is ABANDONED only when the asset is known FAILED (the upload's rule wrote it: nothing
      // of the run is on its way, the vendor accepts again). When that write failed too, the asset is still PENDING: the row
      // stays ENQUEUE_PENDING and the accept sweep re-sends the job (and fails the asset after its bound).
      const abandoned = await this.accepts.abandonIfAssetFailed(acceptId).catch(() => false);
      if (!abandoned) this.log.warn({ assetId: asset.id }, 'Photo model accept: the job was not queued and the asset is not known failed; the accept sweep sends it again.');
      throw error;
    }
    await this.accepts.markEnqueued(asset.id).catch(() => undefined);
    return this.photoModel.view(input.vendorId, input.productId);
  }

  /**
   * Review of 82ad7418 (M-A 2, M-B): after the accept's transaction threw. The row is CLAIMED before the copy is deleted
   * (`abandonIfCopying`): a transaction whose commit went through although the caller saw an error has its row past
   * COPYING, and its copy, now the asset's raw file, stays (the accept sweep then sends its job). Minor 5: a failed
   * delete never masks the answer; the row then stays ABANDONED without `files_deleted_at`, and the accept sweep deletes the
   * copy later. When the row cannot even be read, nothing is deleted; the orphan sweep claims it after its bound.
   */
  private async dropCopyOfUncommitted(acceptId: string, rawKey: string): Promise<void> {
    let claim: 'CLAIMED' | 'ABANDONED' | 'COMMITTED';
    try {
      claim = await this.accepts.abandonIfCopying(acceptId);
    } catch {
      this.log.warn('Photo model accept: the accept row of a failed accept could not be read; the accept sweep handles its copy.');
      return;
    }
    if (claim === 'COMMITTED') {
      this.log.warn({ acceptId }, 'Photo model accept: the accept committed although the call failed; its copy is kept and the accept sweep sends its job.');
      return;
    }
    try {
      await this.storage.deleteStrict(rawKey);
      await this.accepts.markCopyDeleted(acceptId);
    } catch {
      this.log.warn('Photo model accept: the copy of a refused accept could not be deleted now; the accept sweep deletes it.');
    }
  }

  /** A grant read in the accept's transaction (minor 9): the caller's refusal is the 400 of the route; the uploader's the 409. */
  private async consentInTransaction(tx: Prisma.TransactionClient, userId: string, who: 'caller' | 'uploader'): Promise<void> {
    try {
      await this.evidence.objectCaptureConsentVersion(tx, userId, 'PRODUCT_PHOTOS');
    } catch (error) {
      if (!(error instanceof HttpException) || error.getStatus() !== 400) throw error;
      throw new AcceptRefused(who === 'caller'
        ? error
        : conflict('PHOTO_SET_CONSENT_OUTDATED', 'The consent these photos were uploaded under no longer covers building a model; upload them again.'));
    }
  }

  /** The version's normalised GLB, through the shared reader (its key belongs to this run and version; size and sha checked). */
  private async readModel(version: PhotoModelVersionRow): Promise<PhotoModelObject> {
    try {
      const object = await this.storage.getPhotoModelObject(version.glbKey as string, { runId: version.runId, n: version.n });
      if (object.contentType !== 'model/gltf-binary') throw REFUSAL.VERSION_UNAVAILABLE();
      return object;
    } catch (error) {
      if (error instanceof HttpException) throw error;
      if (error instanceof ReviewObjectError && ['REVIEW_STORAGE_UNAVAILABLE', 'REVIEW_OBJECT_TIMEOUT', 'REVIEW_OBJECT_UNREADABLE'].includes(error.code)) {
        throw new ServiceUnavailableException({ code: 'PHOTO_MODEL_FILE_UNAVAILABLE', message: 'The model file cannot be read right now; try again.' });
      }
      // Not there, not what its key names, not this version's: there is no such file to accept.
      throw REFUSAL.VERSION_UNAVAILABLE();
    }
  }
}
