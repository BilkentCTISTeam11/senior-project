import { ConflictException, Inject, Injectable, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { lockObjectProduct } from '../assets/object-promotion';
import { CONSENT_POLICY, type ConsentPolicy, consentLockKey, objectCaptureRequiredVersion } from '../users/consent';
import { PhotoModelAcceptStore } from './accept-store';
import { type Prisma } from '../generated/prisma/client';
import { isPhotoModelAssetTier } from '../capture-evidence/evidence-purpose';
import { type PhotoModelObject, ReviewObjectError, StorageService } from '../storage/storage.service';
import { adminPhotoModelOf, type AdminPhotoModelView } from './admin-projection';
import { PhotoModelRoundStore } from './round-store';
import { PhotoModelRunStore, PhotoModelStoreError } from './run-store';
import { isGlbKeyOf, parseRenders, type PhotoModelView } from './storage-keys';

const notFound = () => new NotFoundException({ code: 'NOT_FOUND', message: 'Not found.' });

/**
 * OC-10a part 10: what the admin's asset review (`AdminAssetsController`, `AdminAssetPhotoModelController`) has to do with
 * a photo model. Every method starts from the ASSET and reaches a run only through `runOfAcceptedAsset` (owner answer 3:
 * an admin sees a photo model only after the vendor accepted a version). Provided by `PhotoModelModule` (stores only, no
 * evidence side), so the admin module can import it without a cycle.
 *
 *  - approve: the photo set the model was built from (`photoSetForApproval`), which the approve transaction expires;
 *  - reject: the run is READY again (`afterRejection`), in the reject transaction;
 *  - detail: the `photoModel` block (`detail`); files: the accepted version's renders and GLB (`readFile`).
 */
@Injectable()
export class PhotoModelAdminReview {
  constructor(
    private readonly runs: PhotoModelRunStore,
    private readonly rounds: PhotoModelRoundStore,
    private readonly storage: StorageService,
    // Review of part 10: the accept rows (M1, M3, minor 1). Required by Nest DI; optional only for TypeScript.
    private readonly accepts?: PhotoModelAcceptStore,
    // Review of 82ad7418 (m2): the consent policy the retry's grant check reads. Required by Nest DI; optional only for
    // TypeScript (without it no photo model is retryable).
    @Inject(CONSENT_POLICY) private readonly policy?: ConsentPolicy,
  ) {}

  /** In the approve transaction (product lock held): the evidence id of the set the accepted model was built from, or null for any other asset. */
  async photoSetForApproval(tx: Prisma.TransactionClient, asset: { id: string; tier: string; repairSourceAssetId: string | null }): Promise<string | null> {
    if (!isPhotoModelAssetTier(asset.tier)) return null;
    return this.runs.photoSetOfAcceptedAsset(asset.repairSourceAssetId ?? asset.id, tx);
  }

  /**
   * Review M1 (c) and M3, in the approve transaction (product lock held, run row locked here): a photo-model asset may be
   * approved only while a version still names it (else the admin would approve without its flags and its acceptance record:
   * 409 PHOTO_MODEL_NOT_LINKED). Returns who must still hold a consent (the set's uploader, the accepting user) and the set;
   * the caller takes their consent locks and reads the grants and the set again under them (`setStillLive`).
   */
  async approvalFacts(tx: Prisma.TransactionClient, assetId: string): Promise<{
    evidenceId: string | null; consentHolders: string[]; setLive: boolean;
    /** Review of 82ad7418: the run to end with the approval (P2) and the accept row, for the audit entry (m1). */
    runId: string | null; acceptId: string;
  }> {
    const facts = await this.accepts?.decisionFacts(assetId, tx, true);
    if (!facts || !facts.linked) {
      throw new ConflictException({ code: 'PHOTO_MODEL_NOT_LINKED', message: 'No version of a model run names this model any more (it was accepted again, or its run is gone); it cannot be approved. Review the newer one.' });
    }
    return {
      evidenceId: facts.evidenceId, consentHolders: [facts.uploaderId, facts.acceptedById].filter((id): id is string => id !== null),
      setLive: facts.setLive && facts.uploaderId !== null && facts.acceptedById !== null, runId: facts.runId, acceptId: facts.acceptId,
    };
  }

  /**
   * Review of 82ad7418 (P2), in the approve transaction after the asset became VALIDATED and its set expired: the run is
   * ended with MODEL_APPROVED now (`endAfterApproval`), so it never reads ACCEPTED-and-idle to its vendor after the
   * approval. False when the run was not live any more.
   */
  async endRunAfterApproval(tx: Prisma.TransactionClient, runId: string): Promise<boolean> {
    return this.runs.endAfterApproval(runId, tx);
  }

  /**
   * Review M1 (a), in the retry's transaction: a FAILED photo-model asset goes back to process-asset only while a version
   * still names it, its run is live with its set, and nothing else of the run is on its way to or in review (the run's row
   * locked). Otherwise 409 ASSET_NOT_RETRYABLE: the vendor accepts the version again.
   *
   * Review of 82ad7418 (m2), as the approve does: the product lock first (the order of the accept and the approve: product,
   * then run and consent locks, so the three cannot deadlock), the run row, the consent locks of the set's uploader and of
   * the accepting user (in id order; a withdrawal takes the same lock before it expires that person's sets), and then the
   * facts read AGAIN under them, with both grants (`consentsHold`): a withdrawal by an accepting user who did not upload the
   * set expires none of the set, so only the grant shows it. 409 ASSET_NOT_RETRYABLE as well.
   */
  async assertRetryable(tx: Prisma.TransactionClient, asset: { id: string; tier: string; productId: string }): Promise<void> {
    if (!isPhotoModelAssetTier(asset.tier)) return;
    const refuse = () => new ConflictException({ code: 'ASSET_NOT_RETRYABLE', message: 'This photo model can no longer be retried here; the vendor must accept the version again.' });
    const required = this.requiredConsentVersion();
    if (!this.accepts || required === null) throw refuse();
    if (!(await lockObjectProduct(tx, asset.productId))) throw refuse();
    const first = await this.accepts.decisionFacts(asset.id, tx, true);
    if (!first || !first.linked || !first.runLive || !first.setLive || first.otherOnItsWay || first.uploaderId === null || first.acceptedById === null) throw refuse();
    for (const userId of [...new Set([first.uploaderId, first.acceptedById])].sort()) {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${consentLockKey(userId)}, 0))`;
    }
    const facts = await this.accepts.decisionFacts(asset.id, tx, false, required);
    if (!facts || !facts.linked || !facts.runLive || !facts.setLive || facts.otherOnItsWay || !facts.consentsHold) throw refuse();
  }

  /**
   * After f4e04259 (coordinator), in the retry's transaction after the asset was set PENDING: the accept row waits for the
   * retry's job (`requeueForRetry`), so a retry whose enqueue and put-back both fail is re-sent by the accept sweep and,
   * after its bounds, failed. Other tiers: nothing. Without the store the retry is refused (it cannot be made recoverable).
   */
  async requeueForRetry(tx: Prisma.TransactionClient, asset: { id: string; tier: string }, jobId: string): Promise<void> {
    if (!isPhotoModelAssetTier(asset.tier)) return;
    const refuse = () => new ConflictException({ code: 'ASSET_NOT_RETRYABLE', message: 'This photo model can no longer be retried here; the vendor must accept the version again.' });
    if (!this.accepts) throw refuse();
    try {
      await this.accepts.requeueForRetry(asset.id, jobId, tx);
    } catch (error) {
      if (error instanceof PhotoModelStoreError) throw refuse();
      throw error;
    }
  }

  /** The retry's job reached the queue: the accept row is confirmed (a failure here is left to the sweep, which confirms it). */
  async retryQueued(asset: { id: string; tier: string }): Promise<void> {
    if (!isPhotoModelAssetTier(asset.tier) || !this.accepts) return;
    await this.accepts.markEnqueued(asset.id);
  }

  /** In the put-back transaction (the asset FAILED again): the accept row's wait ends. */
  async retryNotQueued(tx: Prisma.TransactionClient, asset: { id: string; tier: string }): Promise<void> {
    if (!isPhotoModelAssetTier(asset.tier) || !this.accepts) return;
    await this.accepts.retryNotQueued(asset.id, tx);
  }

  /** The costs page's `retryable` for a photo-model asset: the same rule as `assertRetryable`, read without locks. */
  async retryable(assetId: string): Promise<boolean> {
    const required = this.requiredConsentVersion();
    if (required === null) return false;
    const facts = await this.accepts?.decisionFacts(assetId, undefined, false, required);
    return !!facts && facts.linked && facts.runLive && facts.setLive && !facts.otherOnItsWay && facts.consentsHold;
  }

  /** The version of OBJECT_CAPTURE that covers product photos; null without the policy (then nothing is retryable). */
  private requiredConsentVersion(): number | null {
    return this.policy ? objectCaptureRequiredVersion(this.policy, 'PRODUCT_PHOTOS') : null;
  }

  /** In the reject transaction: the run of a rejected photo model is READY again (the vendor may correct or accept another version). */
  async afterRejection(tx: Prisma.TransactionClient, asset: { id: string; tier: string }): Promise<string | null> {
    if (!isPhotoModelAssetTier(asset.tier)) return null;
    return this.runs.readyAfterRejection(asset.id, tx);
  }

  /** The `photoModel` block of the admin detail, or null when the asset was not made by an accept (or its version was accepted again since). */
  async detail(asset: { id: string; tier: string }, canViewFiles: boolean): Promise<AdminPhotoModelView | null> {
    if (!isPhotoModelAssetTier(asset.tier)) return null;
    const found = await this.runs.runOfAcceptedAsset(asset.id);
    if (!found) return null;
    const [versions, corrections, questions, filesDueAt] = await Promise.all([
      this.runs.versionsOfRunUnscoped(found.run.id), this.rounds.correctionsOfRunUnscoped(found.run.id), this.rounds.questionsOfRunUnscoped(found.run.id),
      this.runs.filesDueAt(found.run.id),
    ]);
    return adminPhotoModelOf({
      assetId: asset.id, run: found.run, acceptedVersionId: found.versionId, versions, corrections, questions, filesDueAt, canViewFiles,
      accept: { linked: found.linked, acceptance: found.acceptance, acceptedById: found.acceptedById },
    });
  }

  /**
   * One file of the accepted version behind an asset: one of its six renders, or its normalised GLB (the run's own file).
   * 404 when the asset was not made by an accept, the run's files are purged, the view is not among the version's renders,
   * or storage says the object is not what its key names; 503 PHOTO_MODEL_FILE_UNAVAILABLE when storage cannot answer. The
   * caller checks the admin's role first.
   */
  async readFile(assetId: string, file: { render: PhotoModelView } | 'glb'): Promise<PhotoModelObject> {
    const found = await this.runs.runOfAcceptedAsset(assetId);
    if (!found || found.run.purgedAt !== null) throw notFound();
    const version = (await this.runs.versionsOfRunUnscoped(found.run.id)).find((candidate) => candidate.id === found.versionId);
    if (!version || version.status !== 'READY' || version.filesPurged) throw notFound();
    const key = file === 'glb'
      ? (isGlbKeyOf(version.glbKey, version) ? version.glbKey : null)
      : parseRenders(version.renders, version)?.find((render) => render.view === file.render)?.key ?? null;
    if (!key) throw notFound();
    try {
      return await this.storage.getPhotoModelObject(key, { runId: found.run.id, n: version.n });
    } catch (error) {
      if (error instanceof ReviewObjectError && ['REVIEW_STORAGE_UNAVAILABLE', 'REVIEW_OBJECT_TIMEOUT', 'REVIEW_OBJECT_UNREADABLE'].includes(error.code)) {
        throw new ServiceUnavailableException({ code: 'PHOTO_MODEL_FILE_UNAVAILABLE', message: 'The file cannot be read right now.' });
      }
      throw notFound();
    }
  }
}
